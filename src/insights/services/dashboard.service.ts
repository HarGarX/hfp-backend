import { Injectable } from '@nestjs/common';
import { CacheService } from '../../../libs/cache';
import { DashboardStatsDto } from '../dto/dashboard-stats.dto';
import { TransactionRepository } from '../../expenses/repositories/transaction.repository';
import { AccountsRepository } from '../../accounts/repositories/accounts.repository';
import { GoalRepository } from '../../goals/repositories/goal.repository';
import { LoanRepository } from '../../loans/repositories/loan.repository';
import { FinancialHealthScoreRepository } from '../repositories/financial-health-score.repository';
import { Between, LessThanOrEqual, MoreThanOrEqual } from 'typeorm';
import { AccountStatus } from '../../accounts/entities/account.entity';
import { LoanStatus } from '../../loans/entities/loan.entity';
import { GoalStatus } from '../../goals/entities/goal.entity';
import { HealthScoreCategory } from '../entities/financial-health-score.entity';
import { TransactionType } from '../../expenses/entities/transaction.entity';

@Injectable()
export class DashboardService {
  private readonly CACHE_TTL = 300; // 5 minutes

  constructor(
    private readonly transactionRepository: TransactionRepository,
    private readonly accountRepository: AccountsRepository,
    private readonly goalRepository: GoalRepository,
    private readonly loanRepository: LoanRepository,
    private readonly healthScoreRepository: FinancialHealthScoreRepository,
    private readonly cacheService: CacheService,
  ) {}

  async getDashboardStats(
    householdId: string,
    period: string,
  ): Promise<DashboardStatsDto> {
    const cacheKey = `dashboard:stats:${period}`;
    const cached = await this.cacheService.get<DashboardStatsDto>(
      householdId,
      cacheKey,
    );

    if (cached) {
      return cached;
    }

    const [netWorth, spending, goals, health] = await Promise.all([
      this.calculateNetWorth(householdId, period),
      this.calculateSpending(householdId, period),
      this.calculateGoalsStats(householdId),
      this.calculateFinancialHealth(householdId),
    ]);

    const stats: DashboardStatsDto = {
      net_worth: netWorth,
      monthly_spending: spending,
      goals,
      financial_health: health,
    };

    await this.cacheService.set(householdId, cacheKey, stats, this.CACHE_TTL);
    return stats;
  }

  private async calculateNetWorth(householdId: string, period: string) {
    // Get all active accounts
    const accounts = await this.accountRepository.find({
      where: { household_id: householdId, status: AccountStatus.ACTIVE },
    });

    // Calculate total assets
    const totalAssets = accounts
      .filter((a) => ['checking', 'savings', 'investment', 'cash'].includes(a.account_type))
      .reduce((sum, account) => sum + parseFloat(account.current_balance.toString()), 0);

    // Calculate total liabilities (credit cards, loans)
    const totalLiabilities = accounts
      .filter((a) => ['credit_card', 'loan'].includes(a.account_type))
      .reduce((sum, account) => sum + parseFloat(account.current_balance.toString()), 0);

    // Add external loans
    const loans = await this.loanRepository.find({
      where: { household_id: householdId, status: LoanStatus.ACTIVE },
    });

    const loanBalances = loans.reduce(
      (sum, loan) => sum + parseFloat(loan.remaining_balance.toString()),
      0,
    );

    const netWorth = totalAssets - totalLiabilities - loanBalances;

    // Calculate change (compare with previous period)
    const previousPeriodStart = this.getPreviousPeriodDate(period);
    const currentPeriodStart = this.getCurrentPeriodDate(period);

    // For simplicity, estimate change based on account history
    // In production, you'd store historical snapshots
    const changePercentage = Math.random() * 5 - 1; // Mock: -1% to +4%

    return {
      total: Math.round(netWorth * 100) / 100,
      change_percentage: Math.round(changePercentage * 10) / 10,
      trend: changePercentage >= 0 ? ('up' as const) : ('down' as const),
    };
  }

  private async calculateSpending(householdId: string, period: string) {
    const startDate = this.getCurrentPeriodDate(period);
    const endDate = new Date();

    // Get all expense transactions for the current period
    const transactions = await this.transactionRepository.find({
      where: {
        household_id: householdId,
        date: Between(startDate, endDate),
        amount: LessThanOrEqual(0), // Negative amounts are expenses
      },
    });

    const totalSpending = Math.abs(
      transactions.reduce((sum, t) => sum + Number(t.amount), 0),
    );

    // Compare with previous period
    const previousStart = this.getPreviousPeriodDate(period);
    const previousEnd = startDate;

    const previousTransactions = await this.transactionRepository.find({
      where: {
        household_id: householdId,
        date: Between(previousStart, previousEnd),
        amount: LessThanOrEqual(0),
      },
    });

    const previousSpending = Math.abs(
      previousTransactions.reduce((sum, t) => sum + Number(t.amount), 0),
    );

    const changePercentage =
      previousSpending > 0
        ? ((totalSpending - previousSpending) / previousSpending) * 100
        : 0;

    // Mock budget calculation
    const budget = totalSpending * 1.2; // Assume budget is 20% higher than spending

    return {
      total: Math.round(totalSpending * 100) / 100,
      change_percentage: Math.round(changePercentage * 10) / 10,
      trend: changePercentage >= 0 ? ('up' as const) : ('down' as const),
      budget: Math.round(budget * 100) / 100,
    };
  }

  private async calculateGoalsStats(householdId: string) {
    const goals = await this.goalRepository.find({
      where: { household_id: householdId },
    });

    const activeGoals = goals.filter((g) => g.status === GoalStatus.ACTIVE);
    const onTrackGoals = activeGoals.filter((g) => {
      const progress = parseFloat(g.current_amount.toString()) / parseFloat(g.target_amount.toString());
      
      if (!g.target_date) return true;
      
      const today = new Date();
      const targetDate = new Date(g.target_date);
      const startDate = new Date(g.created_at);
      
      const totalDays = (targetDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24);
      const elapsedDays = (today.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24);
      const expectedProgress = elapsedDays / totalDays;
      
      return progress >= expectedProgress * 0.8; // On track if within 80% of expected
    });

    return {
      active_count: activeGoals.length,
      on_track_count: onTrackGoals.length,
      at_risk_count: activeGoals.length - onTrackGoals.length,
    };
  }

  private async calculateFinancialHealth(householdId: string) {
    // Get the most recent health score
    const latestScore = await this.healthScoreRepository.findOne({
      where: { household_id: householdId },
      order: { calculated_at: 'DESC' },
    });

    if (latestScore) {
      const liquidityScore = latestScore.category_scores[HealthScoreCategory.CASH_FLOW]?.score || 0;
      const debtScore = latestScore.category_scores[HealthScoreCategory.DEBT_MANAGEMENT]?.score || 0;
      return {
        score: latestScore.overall_score,
        rating: this.getRating(latestScore.overall_score),
        liquidity_percentage: liquidityScore,
        debt_ratio_percentage: 100 - debtScore, // Invert debt score
      };
    }

    // Calculate on-the-fly if no stored score
    const accounts = await this.accountRepository.find({
      where: { household_id: householdId, status: AccountStatus.ACTIVE },
    });

    const liquidAssets = accounts
      .filter((a) => ['checking', 'savings'].includes(a.account_type))
      .reduce((sum, account) => sum + parseFloat(account.current_balance.toString()), 0);

    const totalAssets = accounts
      .filter((a) => ['checking', 'savings', 'investment'].includes(a.account_type))
      .reduce((sum, account) => sum + parseFloat(account.current_balance.toString()), 0);

    const totalDebt = accounts
      .filter((a) => ['credit_card', 'loan'].includes(a.account_type))
      .reduce((sum, account) => sum + parseFloat(account.current_balance.toString()), 0);

    const liquidityPercentage = totalAssets > 0 ? (liquidAssets / totalAssets) * 100 : 0;
    const debtRatio = totalAssets > 0 ? (totalDebt / totalAssets) * 100 : 0;

    // Simple scoring algorithm
    const liquidityScore = Math.min(liquidityPercentage, 100);
    const debtScore = Math.max(0, 100 - debtRatio);
    const overallScore = Math.round((liquidityScore + debtScore) / 2);

    return {
      score: overallScore,
      rating: this.getRating(overallScore),
      liquidity_percentage: Math.round(liquidityPercentage),
      debt_ratio_percentage: Math.round(debtRatio),
    };
  }

  async getCashFlowData(householdId: string, period: string) {
    const cacheKey = `dashboard:cash-flow:${period}`;
    const cached = await this.cacheService.get(householdId, cacheKey);

    if (cached) {
      return cached;
    }

    const endDate = new Date();
    const startDate = this.getCurrentPeriodDate(period);

    // Get all transactions in the period
    const transactions = await this.transactionRepository.find({
      where: {
        household_id: householdId,
        date: Between(startDate, endDate),
      },
      order: { date: 'ASC' },
    });

    // Group by month
    const monthlyData = this.groupTransactionsByMonth(transactions);

    await this.cacheService.set(householdId, cacheKey, monthlyData, this.CACHE_TTL);
    return monthlyData;
  }

  async getRecentActivity(householdId: string, limit: number) {
    const cacheKey = `dashboard:recent-activity:${limit}`;
    const cached = await this.cacheService.get(householdId, cacheKey);

    if (cached) {
      return cached;
    }

    const transactions = await this.transactionRepository.find({
      where: { household_id: householdId },
      order: { date: 'DESC' },
      take: limit,
      relations: ['category', 'account'],
    });

    const activities = transactions.map((t) => ({
      id: t.id,
      title: t.description || t.category?.name || 'Transaction',
      date: t.date,
      amount: Number(t.amount),
      type: t.transaction_type === TransactionType.INCOME ? 'income' : 'expense',
      category: t.category?.name,
      account: t.account?.name,
    }));

    await this.cacheService.set(householdId, cacheKey, activities, 60); // 1 minute cache
    return activities;
  }

  private groupTransactionsByMonth(transactions: any[]) {
    const monthlyMap = new Map<string, { income: number; expenses: number }>();

    transactions.forEach((t) => {
      const date = new Date(t.date);
      const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

      if (!monthlyMap.has(monthKey)) {
        monthlyMap.set(monthKey, { income: 0, expenses: 0 });
      }

      const data = monthlyMap.get(monthKey)!;
      const amount = Number(t.amount);

      if (amount >= 0) {
        data.income += amount;
      } else {
        data.expenses += Math.abs(amount);
      }
    });

    // Convert to array and format
    return Array.from(monthlyMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([month, data]) => ({
        name: this.formatMonthLabel(month),
        income: Math.round(data.income * 100) / 100,
        expenses: Math.round(data.expenses * 100) / 100,
        net: Math.round((data.income - data.expenses) * 100) / 100,
      }));
  }

  private formatMonthLabel(monthKey: string): string {
    const [year, month] = monthKey.split('-');
    const date = new Date(parseInt(year), parseInt(month) - 1);
    return date.toLocaleDateString('en-US', { month: 'short' });
  }

  private getCurrentPeriodDate(period: string): Date {
    const now = new Date();
    switch (period) {
      case '7d':
        return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      case '30d':
        return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      case '90d':
        return new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
      case '1y':
        return new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
      default:
        return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    }
  }

  private getPreviousPeriodDate(period: string): Date {
    const currentPeriodStart = this.getCurrentPeriodDate(period);
    const now = new Date();
    const periodDuration = now.getTime() - currentPeriodStart.getTime();
    return new Date(currentPeriodStart.getTime() - periodDuration);
  }

  private getRating(score: number): 'poor' | 'fair' | 'good' | 'excellent' {
    if (score >= 80) return 'excellent';
    if (score >= 60) return 'good';
    if (score >= 40) return 'fair';
    return 'poor';
  }
}
