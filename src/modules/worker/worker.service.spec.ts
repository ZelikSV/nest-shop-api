import { Test, type TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import type { ConsumeMessage } from 'amqplib';

import { WorkerService } from './worker.service';
import { RabbitmqService } from '../rabbitmq/rabbitmq.service';
import { Order } from '../orders/order.entity';
import { ProcessedMessage } from './processed-message.entity';
import { OrderStatus } from '../../common/types/orders';
import { QUEUES, type OrderMessage } from '../rabbitmq/rabbitmq.constants';

type HandleMessageFn = (
  channel: { ack: (msg: ConsumeMessage) => void },
  msg: ConsumeMessage,
) => Promise<void>;
interface WorkerServiceTested {
  handleMessage: HandleMessageFn;
}

function makeMessage(partial: Partial<OrderMessage> = {}): ConsumeMessage {
  const payload: OrderMessage = {
    messageId: 'msg-0001',
    orderId: 'order-0001',
    createdAt: new Date().toISOString(),
    attempt: 0,
    producer: 'orders-api',
    eventName: 'order.created',
    ...partial,
  };
  return { content: Buffer.from(JSON.stringify(payload)) } as ConsumeMessage;
}

describe('WorkerService', () => {
  let testable: WorkerServiceTested;

  const mockEm = {
    insert: jest.fn(),
    update: jest.fn(),
  };

  const mockDataSource = {
    transaction: jest
      .fn()
      .mockImplementation(async (cb: (em: typeof mockEm) => Promise<void>) => cb(mockEm)),
  };

  const mockRabbitmqService = {
    getConnection: jest.fn(),
    publish: jest.fn().mockResolvedValue(undefined),
  };

  const mockAck = jest.fn();
  const mockChannel = { ack: mockAck };

  beforeEach(async () => {
    jest.spyOn(WorkerService.prototype, 'onModuleInit').mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WorkerService,
        { provide: DataSource, useValue: mockDataSource },
        { provide: RabbitmqService, useValue: mockRabbitmqService },
      ],
    }).compile();

    testable = module.get<WorkerService>(WorkerService) as unknown as WorkerServiceTested;
    jest.clearAllMocks();
    mockDataSource.transaction.mockImplementation(
      async (cb: (em: typeof mockEm) => Promise<void>) => cb(mockEm),
    );
  });

  describe('handleMessage', () => {
    it('inserts ProcessedMessage, updates order to PROCESSED, and acks on success', async () => {
      mockEm.insert.mockResolvedValue({});
      mockEm.update.mockResolvedValue({});

      await testable.handleMessage(mockChannel, makeMessage());

      expect(mockEm.insert).toHaveBeenCalledWith(
        ProcessedMessage,
        expect.objectContaining({ messageId: 'msg-0001', orderId: 'order-0001' }),
      );
      expect(mockEm.update).toHaveBeenCalledWith(
        Order,
        'order-0001',
        expect.objectContaining({ status: OrderStatus.PROCESSED }),
      );
      expect(mockAck).toHaveBeenCalled();
    });

    it('acks without updating order when message is a duplicate (unique violation)', async () => {
      const pgDuplicateError = Object.assign(new Error('duplicate key'), { code: '23505' });
      mockEm.insert.mockRejectedValue(pgDuplicateError);

      await testable.handleMessage(mockChannel, makeMessage());

      expect(mockEm.update).not.toHaveBeenCalled();
      expect(mockAck).toHaveBeenCalled();
    });

    it('schedules retry with incremented attempt and acks on transient failure', async () => {
      jest.useFakeTimers();
      mockEm.insert.mockResolvedValue({});
      mockEm.update.mockRejectedValue(new Error('DB connection lost'));

      const handlePromise = testable.handleMessage(mockChannel, makeMessage({ attempt: 0 }));
      await jest.runAllTimersAsync();
      await handlePromise;

      expect(mockAck).toHaveBeenCalled();
      expect(mockRabbitmqService.publish).toHaveBeenCalledWith(
        QUEUES.ORDERS_PROCESS,
        expect.objectContaining({ attempt: 1, messageId: 'msg-0001' }),
      );

      jest.useRealTimers();
    });

    it('publishes to DLQ and acks after final attempt exhausted', async () => {
      mockEm.insert.mockResolvedValue({});
      mockEm.update.mockRejectedValue(new Error('DB connection lost'));

      // attempt = 2 → nextAttempt = 3 = MAX_ATTEMPTS → goes to DLQ
      await testable.handleMessage(mockChannel, makeMessage({ attempt: 2 }));

      expect(mockRabbitmqService.publish).toHaveBeenCalledWith(
        QUEUES.ORDERS_DLQ,
        expect.objectContaining({ messageId: 'msg-0001' }),
      );
      expect(mockAck).toHaveBeenCalled();
    });
  });
});
