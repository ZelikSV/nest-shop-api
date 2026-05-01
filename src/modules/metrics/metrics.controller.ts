import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { MetricsService } from './metrics.service';

@Controller('metrics')
export class MetricsController {
  constructor(private readonly metricsService: MetricsService) {}

  @Get()
  async metrics(@Res() res: Response): Promise<void> {
    const body = await this.metricsService.registry.metrics();
    res.set('Content-Type', this.metricsService.registry.contentType);
    res.end(body);
  }
}
