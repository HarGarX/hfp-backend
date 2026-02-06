import {
  Controller,
  Get,
  UseGuards,
  UseInterceptors,
  Request,
  Query,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiQuery,
} from '@nestjs/swagger';
import { DashboardService } from '../services/dashboard.service';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { TenantContextInterceptor } from '../../shared/interceptors/tenant-context.interceptor';
import { HouseholdGuard } from '../../shared/guards/household.guard';
import { HouseholdThrottlerGuard } from '../../../libs/throttle';
import { DashboardStatsDto } from '../dto/dashboard-stats.dto';

@ApiTags('dashboard')
@Controller('dashboard')
@UseGuards(JwtAuthGuard, HouseholdGuard, HouseholdThrottlerGuard)
@UseInterceptors(TenantContextInterceptor)
@ApiBearerAuth()
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get('stats')
  @ApiOperation({
    summary: 'Get dashboard statistics',
    description: 'Retrieve comprehensive dashboard statistics including net worth, spending, goals, and financial health',
  })
  @ApiQuery({
    name: 'period',
    required: false,
    enum: ['7d', '30d', '90d', '1y'],
    description: 'Time period for statistics (default: 30d)',
  })
  @ApiResponse({
    status: 200,
    description: 'Dashboard statistics retrieved successfully',
    type: DashboardStatsDto,
  })
  async getDashboardStats(
    @Request() req: any,
    @Query('period') period?: string,
  ): Promise<DashboardStatsDto> {
    return this.dashboardService.getDashboardStats(
      req.user.householdId,
      period || '30d',
    );
  }

  @Get('cash-flow')
  @ApiOperation({
    summary: 'Get cash flow data',
    description: 'Retrieve income vs expenses trend for charts',
  })
  @ApiQuery({
    name: 'period',
    required: false,
    enum: ['7d', '30d', '90d', '1y'],
    description: 'Time period for cash flow (default: 90d)',
  })
  @ApiResponse({
    status: 200,
    description: 'Cash flow data retrieved successfully',
  })
  async getCashFlow(
    @Request() req: any,
    @Query('period') period?: string,
  ) {
    return this.dashboardService.getCashFlowData(
      req.user.householdId,
      period || '90d',
    );
  }

  @Get('recent-activity')
  @ApiOperation({
    summary: 'Get recent transactions',
    description: 'Retrieve the most recent financial activities',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Number of activities to return (default: 5)',
  })
  @ApiResponse({
    status: 200,
    description: 'Recent activities retrieved successfully',
  })
  async getRecentActivity(
    @Request() req: any,
    @Query('limit') limit?: number,
  ) {
    return this.dashboardService.getRecentActivity(
      req.user.householdId,
      limit || 5,
    );
  }
}
