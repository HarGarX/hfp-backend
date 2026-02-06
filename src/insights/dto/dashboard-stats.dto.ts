import { ApiProperty } from '@nestjs/swagger';

export class NetWorthDto {
  @ApiProperty({ example: 142500.00 })
  total: number;

  @ApiProperty({ example: 2.5 })
  change_percentage: number;

  @ApiProperty({ example: 'up' })
  trend: 'up' | 'down';
}

export class SpendingDto {
  @ApiProperty({ example: 3240.50 })
  total: number;

  @ApiProperty({ example: 12 })
  change_percentage: number;

  @ApiProperty({ example: 'up' })
  trend: 'up' | 'down';

  @ApiProperty({ example: 3500.00 })
  budget: number;
}

export class GoalsStatsDto {
  @ApiProperty({ example: 4 })
  active_count: number;

  @ApiProperty({ example: 3 })
  on_track_count: number;

  @ApiProperty({ example: 1 })
  at_risk_count: number;
}

export class FinancialHealthDto {
  @ApiProperty({ example: 85 })
  score: number;

  @ApiProperty({ example: 'excellent' })
  rating: 'poor' | 'fair' | 'good' | 'excellent';

  @ApiProperty({ example: 80 })
  liquidity_percentage: number;

  @ApiProperty({ example: 30 })
  debt_ratio_percentage: number;
}

export class DashboardStatsDto {
  @ApiProperty({ type: NetWorthDto })
  net_worth: NetWorthDto;

  @ApiProperty({ type: SpendingDto })
  monthly_spending: SpendingDto;

  @ApiProperty({ type: GoalsStatsDto })
  goals: GoalsStatsDto;

  @ApiProperty({ type: FinancialHealthDto })
  financial_health: FinancialHealthDto;
}
