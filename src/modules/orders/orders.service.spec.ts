import { Test, type TestingModule } from '@nestjs/testing';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { OrdersService } from './orders.service';
import { Order } from './order.entity';
import { OrderItem } from './order-item.entity';
import { Product } from '../products/product.entity';
import { FileRecord } from '../files/file-record.entity';
import { StorageService } from '../files/storage.service';
import { RabbitmqService } from '../rabbitmq/rabbitmq.service';
import { PaymentsClientService } from '../payments-client/payments-client.service';
import { AuditLogService } from 'src/common/audit/audit-log.service';
import { OrderStatus } from '../../common/types/orders';
import { QUEUES } from '../rabbitmq/rabbitmq.constants';
import type { CreateOrderDto } from './dto/create-order.dto';

const ORDER_ID = 'a1b2c3d4-0000-0000-0000-000000000001';
const USER_ID = 'a1b2c3d4-0000-0000-0000-000000000002';
const PRODUCT_ID = 'a1b2c3d4-0000-0000-0000-000000000003';

const mockOrder = {
  id: ORDER_ID,
  userId: USER_ID,
  status: OrderStatus.PENDING,
  totalPrice: 100,
  idempotencyKey: 'idem-key-1',
  invoiceFileId: null,
  processedAt: null,
  items: [],
  createdAt: new Date(),
  updatedAt: new Date(),
} as unknown as Order;

const mockOrderRepository = {
  findOne: jest.fn(),
  update: jest.fn(),
};
const mockFileRecordRepository = { findOne: jest.fn() };
const mockStorageService = { generatePresignedDownloadUrl: jest.fn() };
const mockRabbitmqService = { publish: jest.fn().mockResolvedValue(undefined) };
const mockPaymentsClientService = { authorize: jest.fn() };
const mockAuditLogService = { log: jest.fn() };

const mockQueryBuilderForLock = {
  setLock: jest.fn().mockReturnThis(),
  whereInIds: jest.fn().mockReturnThis(),
  orderBy: jest.fn().mockReturnThis(),
  getMany: jest.fn(),
};

const mockQueryBuilderForStockUpdate = {
  update: jest.fn().mockReturnThis(),
  set: jest.fn().mockReturnThis(),
  where: jest.fn().mockReturnThis(),
  execute: jest.fn().mockResolvedValue({}),
};

const mockManager = {
  createQueryBuilder: jest.fn().mockImplementation((entity) => {
    if (entity === Product) {
      return mockQueryBuilderForLock;
    }
    return mockQueryBuilderForStockUpdate;
  }),
  create: jest.fn(),
  save: jest.fn(),
};

const mockQueryRunner = {
  connect: jest.fn().mockResolvedValue(undefined),
  startTransaction: jest.fn().mockResolvedValue(undefined),
  commitTransaction: jest.fn().mockResolvedValue(undefined),
  rollbackTransaction: jest.fn().mockResolvedValue(undefined),
  release: jest.fn().mockResolvedValue(undefined),
  manager: mockManager,
};

const mockDataSource = {
  createQueryRunner: jest.fn().mockReturnValue(mockQueryRunner),
};

describe('OrdersService', () => {
  let service: OrdersService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrdersService,
        { provide: getRepositoryToken(Order), useValue: mockOrderRepository },
        { provide: getRepositoryToken(FileRecord), useValue: mockFileRecordRepository },
        { provide: getRepositoryToken(OrderItem), useValue: {} },
        { provide: DataSource, useValue: mockDataSource },
        { provide: StorageService, useValue: mockStorageService },
        { provide: RabbitmqService, useValue: mockRabbitmqService },
        { provide: PaymentsClientService, useValue: mockPaymentsClientService },
        { provide: AuditLogService, useValue: mockAuditLogService },
      ],
    }).compile();

    service = module.get<OrdersService>(OrdersService);
    jest.clearAllMocks();
  });

  describe('findOrderById', () => {
    it('throws NotFoundException when order does not exist', async () => {
      mockOrderRepository.findOne.mockResolvedValue(null);

      await expect(service.findOrderById('non-existent')).rejects.toThrow(NotFoundException);
    });

    it('returns order with null invoiceUrl when no invoiceFileId', async () => {
      mockOrderRepository.findOne.mockResolvedValue(mockOrder);

      const result = await service.findOrderById(ORDER_ID);

      expect(result).toEqual({ ...mockOrder, invoiceUrl: null });
      expect(mockFileRecordRepository.findOne).not.toHaveBeenCalled();
    });

    it('generates presigned invoiceUrl when invoiceFileId is set', async () => {
      const orderWithInvoice = { ...mockOrder, invoiceFileId: 'file-1' };
      const fileRecord = { id: 'file-1', key: 'uploads/invoice.pdf' };

      mockOrderRepository.findOne.mockResolvedValue(orderWithInvoice);
      mockFileRecordRepository.findOne.mockResolvedValue(fileRecord);
      mockStorageService.generatePresignedDownloadUrl.mockResolvedValue(
        'https://s3.example.com/invoice.pdf',
      );

      const result = await service.findOrderById(ORDER_ID);

      expect(result.invoiceUrl).toBe('https://s3.example.com/invoice.pdf');
      expect(mockStorageService.generatePresignedDownloadUrl).toHaveBeenCalledWith(
        'uploads/invoice.pdf',
      );
    });
  });

  describe('createOrder', () => {
    const dto: CreateOrderDto = {
      userId: USER_ID,
      idempotencyKey: 'idem-key-1',
      items: [{ productId: PRODUCT_ID, quantity: 2 }],
    };

    it('returns existing order when idempotency key matches', async () => {
      mockOrderRepository.findOne.mockResolvedValue(mockOrder);
      mockPaymentsClientService.authorize.mockResolvedValue({
        paymentId: 'pay-001',
        status: 'AUTHORIZED',
      });

      const result = await service.createOrder(dto);

      expect(result).toMatchObject({
        id: ORDER_ID,
        paymentId: 'pay-001',
        paymentStatus: 'AUTHORIZED',
      });
      expect(mockDataSource.createQueryRunner).not.toHaveBeenCalled();
    });

    it('creates new order, publishes to queue, and returns payment info', async () => {
      const savedOrder = {
        ...mockOrder,
        items: [{ id: 'item-1', orderId: ORDER_ID, productId: PRODUCT_ID, quantity: 2, price: 50 }],
      };
      const mockProduct = { id: PRODUCT_ID, name: 'Widget', price: 50, stock: 10 } as Product;

      mockOrderRepository.findOne.mockResolvedValue(null);
      mockQueryBuilderForLock.getMany.mockResolvedValue([mockProduct]);
      mockManager.create
        .mockReturnValueOnce(savedOrder) // Order
        .mockReturnValue(savedOrder.items[0]); // OrderItem
      mockManager.save
        .mockResolvedValueOnce(savedOrder) // Order
        .mockResolvedValueOnce(savedOrder.items); // OrderItems
      mockPaymentsClientService.authorize.mockResolvedValue({
        paymentId: 'pay-002',
        status: 'AUTHORIZED',
      });

      const result = await service.createOrder(dto);

      expect(mockQueryRunner.commitTransaction).toHaveBeenCalled();
      expect(mockRabbitmqService.publish).toHaveBeenCalledWith(
        QUEUES.ORDERS_PROCESS,
        expect.objectContaining({ orderId: savedOrder.id, eventName: 'order.created' }),
      );
      expect(result.paymentId).toBe('pay-002');
    });

    it('throws ConflictException when product stock is insufficient', async () => {
      const productWithNoStock = { id: PRODUCT_ID, name: 'Widget', price: 50, stock: 0 } as Product;

      mockOrderRepository.findOne.mockResolvedValue(null);
      mockQueryBuilderForLock.getMany.mockResolvedValue([productWithNoStock]);

      await expect(service.createOrder(dto)).rejects.toThrow(ConflictException);
      expect(mockQueryRunner.rollbackTransaction).toHaveBeenCalled();
      expect(mockQueryRunner.release).toHaveBeenCalled();
    });
  });
});
