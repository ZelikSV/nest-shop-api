import { Injectable, Logger } from '@nestjs/common';

export enum AuditAction {
  AUTH_LOGIN_SUCCESS = 'auth.login_success',
  AUTH_LOGIN_FAILED = 'auth.login_failed',
  AUTH_REGISTER = 'auth.register',
  ORDER_CREATED = 'order.created',
  ORDER_STATUS_CHANGED = 'order.status_changed',
  PRODUCT_CREATED = 'product.created',
  PRODUCT_UPDATED = 'product.updated',
  PRODUCT_DELETED = 'product.deleted',
}

export interface AuditEvent {
  action: AuditAction;
  actorId?: string;
  actorRole?: string;
  targetType?: string;
  targetId?: string;
  outcome: 'success' | 'failure';
  reason?: string;
  ip?: string;
  userAgent?: string;
  correlationId?: string;
}

@Injectable()
export class AuditLogService {
  private readonly logger = new Logger('AUDIT');

  log(event: AuditEvent): void {
    this.logger.log(
      JSON.stringify({
        ...event,
        timestamp: new Date().toISOString(),
      }),
    );
  }
}
