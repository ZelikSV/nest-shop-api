import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';

import { UsersService } from 'src/modules/users/users.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { AuditLogService, AuditAction } from 'src/common/audit/audit-log.service';

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly auditLog: AuditLogService,
  ) {}

  async register(dto: RegisterDto) {
    const hashedPassword = await bcrypt.hash(dto.password, 10);

    const user = await this.usersService.createAuthUser({
      firstName: dto.firstName,
      lastName: dto.lastName,
      age: dto.age,
      email: dto.email,
      password: hashedPassword,
    });

    const accessToken = this.jwtService.sign({
      sub: user.id,
      email: user.email,
      role: user.role,
    });

    this.auditLog.log({
      action: AuditAction.AUTH_REGISTER,
      actorId: user.id,
      actorRole: user.role,
      targetType: 'User',
      targetId: user.id,
      outcome: 'success',
    });

    return { accessToken };
  }

  async login(dto: LoginDto, meta?: { ip?: string; userAgent?: string; correlationId?: string }) {
    const user = await this.usersService.findByEmail(dto.email);

    if (!user) {
      this.auditLog.log({
        action: AuditAction.AUTH_LOGIN_FAILED,
        targetType: 'User',
        outcome: 'failure',
        reason: 'user_not_found',
        ...meta,
      });
      throw new UnauthorizedException('Invalid credentials');
    }

    const isPasswordValid = await bcrypt.compare(dto.password, user.password);

    if (!isPasswordValid) {
      this.auditLog.log({
        action: AuditAction.AUTH_LOGIN_FAILED,
        actorId: user.id,
        targetType: 'User',
        targetId: user.id,
        outcome: 'failure',
        reason: 'invalid_password',
        ...meta,
      });
      throw new UnauthorizedException('Invalid credentials');
    }

    const accessToken = this.jwtService.sign({
      sub: user.id,
      email: user.email,
      role: user.role,
    });

    this.auditLog.log({
      action: AuditAction.AUTH_LOGIN_SUCCESS,
      actorId: user.id,
      actorRole: user.role,
      targetType: 'User',
      targetId: user.id,
      outcome: 'success',
      ...meta,
    });

    return { accessToken };
  }

  async getProfile(userId: string) {
    return this.usersService.getUserById(userId);
  }
}
