import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { CacheService } from '../../../libs/cache';
import { Transaction, TransactionType, TransactionStatus } from '../entities/transaction.entity';
import { CreateTransactionDto, UpdateTransactionDto } from '../dto';
import { TransactionRepository } from '../repositories/transaction.repository';
import { AccountsRepository } from '../../accounts/repositories/accounts.repository';

export interface TransactionQueryOptions {
  search?: string;
  transaction_type?: TransactionType;
  status?: TransactionStatus;
  category_id?: string;
  account_id?: string;
  start_date?: string;
  end_date?: string;
  min_amount?: number;
  max_amount?: number;
  tags?: string[];
  page?: number;
  limit?: number;
}

export interface TransactionSummary {
  totalTransactions: number;
  totalIncome: number;
  totalExpenses: number;
  netAmount: number;
  averageTransactionAmount: number;
  transactionsByType: Record<TransactionType, number>;
  transactionsByStatus: Record<TransactionStatus, number>;
}

@Injectable()
export class TransactionService {
  private readonly CACHE_TTL = 180; // 3 minutes (shorter for frequently changing data)
  
  constructor(
    private readonly transactionRepository: TransactionRepository,
    private readonly accountRepository: AccountsRepository,
    private readonly cacheService: CacheService,
  ) {}

  async create(
    createTransactionDto: CreateTransactionDto,
    householdId: string,
    userId: string,
  ): Promise<Transaction> {
    // Validate account belongs to household
    const account = await this.accountRepository.findByIdWithHousehold(
      householdId,
      createTransactionDto.account_id,
    );

    if (!account) {
      throw new NotFoundException('Account not found or does not belong to household');
    }

    // Validate sufficient balance for expenses (prevent overdraft)
    if (
      createTransactionDto.transaction_type === TransactionType.EXPENSE &&
      createTransactionDto.status === TransactionStatus.COMPLETED
    ) {
      const transactionAmount = Number(createTransactionDto.amount);
      const availableBalance = Number(account.available_balance || account.current_balance);
      
      if (transactionAmount > availableBalance) {
        throw new BadRequestException(
          `Insufficient balance. Available: $${availableBalance.toFixed(2)}, Required: $${transactionAmount.toFixed(2)}`
        );
      }
    }

    // Validate transfer account if provided
    if (createTransactionDto.transfer_account_id) {
      const transferAccount = await this.accountRepository.findByIdWithHousehold(
        householdId,
        createTransactionDto.transfer_account_id,
      );

      if (!transferAccount) {
        throw new NotFoundException('Transfer account not found or does not belong to household');
      }

      if (createTransactionDto.transaction_type !== TransactionType.TRANSFER) {
        throw new BadRequestException('Transfer account can only be specified for transfer transactions');
      }
    }

    // Validate transfer transactions require transfer_account_id
    if (createTransactionDto.transaction_type === TransactionType.TRANSFER && !createTransactionDto.transfer_account_id) {
      throw new BadRequestException('Transfer account is required for transfer transactions');
    }

    // Validate recurring transaction fields
    if (createTransactionDto.is_recurring && !createTransactionDto.recurring_frequency) {
      throw new BadRequestException('Recurring frequency is required for recurring transactions');
    }

    const transaction = this.transactionRepository.create({
      ...createTransactionDto,
      household_id: householdId,
      created_by: userId,
      date: new Date(createTransactionDto.date),
      recurring_end_date: createTransactionDto.recurring_end_date 
        ? new Date(createTransactionDto.recurring_end_date) 
        : undefined,
    });

    const savedTransaction = await this.transactionRepository.saveWithHousehold(householdId, transaction);
    
    // Update account balance incrementally (only for completed transactions)
    if (createTransactionDto.status === TransactionStatus.COMPLETED) {
      await this.updateAccountBalance(
        householdId,
        createTransactionDto.account_id,
        createTransactionDto.amount,
        createTransactionDto.transaction_type,
        false,
      );
    }
    
    // Invalidate transaction cache
    await this.cacheService.del(householdId, 'transactions:list');
    await this.cacheService.del(householdId, 'transactions:summary');
    // Invalidate dashboard cache since stats have changed
    await this.invalidateDashboardCache(householdId);
    
    return savedTransaction;
  }

  async findAll(
    householdId: string,
    options: TransactionQueryOptions = {},
  ): Promise<{ transactions: Transaction[]; meta: any }> {
    const {
      search,
      transaction_type,
      status,
      category_id,
      account_id,
      start_date,
      end_date,
      min_amount,
      max_amount,
      tags,
      page = 1,
      limit = 50,
    } = options;

    const query = this.transactionRepository
      .createQueryBuilderWithHousehold(householdId, 'transaction')
      .leftJoinAndSelect('transaction.account', 'account')
      .leftJoinAndSelect('transaction.category', 'category')
      .leftJoinAndSelect('transaction.transfer_account', 'transfer_account')
      .leftJoinAndSelect('transaction.created_by_user', 'user')
      .orderBy('transaction.date', 'DESC')
      .addOrderBy('transaction.created_at', 'DESC');

    // Apply filters
    if (search) {
      query.andWhere(
        '(transaction.description ILIKE :search OR transaction.merchant ILIKE :search OR transaction.notes ILIKE :search)',
        { search: `%${search}%` },
      );
    }

    if (transaction_type) {
      query.andWhere('transaction.transaction_type = :transaction_type', { transaction_type });
    }

    if (status) {
      query.andWhere('transaction.status = :status', { status });
    }

    if (category_id) {
      query.andWhere('transaction.category_id = :category_id', { category_id });
    }

    if (account_id) {
      query.andWhere('(transaction.account_id = :account_id OR transaction.transfer_account_id = :account_id)', { account_id });
    }

    if (start_date) {
      query.andWhere('transaction.date >= :start_date', { start_date });
    }

    if (end_date) {
      query.andWhere('transaction.date <= :end_date', { end_date });
    }

    if (min_amount !== undefined) {
      query.andWhere('transaction.amount >= :min_amount', { min_amount });
    }

    if (max_amount !== undefined) {
      query.andWhere('transaction.amount <= :max_amount', { max_amount });
    }

    if (tags && tags.length > 0) {
      query.andWhere('transaction.tags && :tags', { tags });
    }

    // Pagination
    const offset = (page - 1) * limit;
    query.skip(offset).take(limit);

    const [transactions, total] = await query.getManyAndCount();

    return {
      transactions,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: string, householdId: string): Promise<Transaction> {
    // Try cache first
    const cacheKey = `transactions:${id}`;
    const cached = await this.cacheService.get<Transaction>(householdId, cacheKey);
    
    if (cached) {
      return cached;
    }
    
    const transaction = await this.transactionRepository.findOneWithHousehold(householdId, {
      where: { id },
      relations: ['account', 'category', 'transfer_account', 'created_by_user'],
    });

    if (!transaction) {
      throw new NotFoundException('Transaction not found');
    }

    // Cache the result
    await this.cacheService.set(householdId, cacheKey, transaction, this.CACHE_TTL);

    return transaction;
  }

  async update(
    id: string,
    householdId: string,
    updateTransactionDto: UpdateTransactionDto,
    userId: string,
  ): Promise<Transaction> {
    const transaction = await this.findOne(id, householdId);

    // Validate account if being updated
    if (updateTransactionDto.account_id && updateTransactionDto.account_id !== transaction.account_id) {
      const account = await this.accountRepository.findByIdWithHousehold(
        householdId,
        updateTransactionDto.account_id,
      );

      if (!account) {
        throw new NotFoundException('Account not found or does not belong to household');
      }
    }

    // Validate transfer account if being updated
    if (updateTransactionDto.transfer_account_id) {
      const transferAccount = await this.accountRepository.findByIdWithHousehold(
        householdId,
        updateTransactionDto.transfer_account_id,
      );

      if (!transferAccount) {
        throw new NotFoundException('Transfer account not found or does not belong to household');
      }
    }

    Object.assign(transaction, {
      ...updateTransactionDto,
      date: updateTransactionDto.date ? new Date(updateTransactionDto.date) : transaction.date,
      recurring_end_date: updateTransactionDto.recurring_end_date 
        ? new Date(updateTransactionDto.recurring_end_date) 
        : transaction.recurring_end_date,
    });

    const oldAmount = Number(transaction.amount);
    const oldType = transaction.transaction_type;
    const oldStatus = transaction.status;
    const oldAccountId = transaction.account_id;
    
    const updated = await this.transactionRepository.saveWithHousehold(householdId, transaction);

    // Handle balance updates based on what changed
    const newAmount = Number(updated.amount);
    const newType = updated.transaction_type;
    const newStatus = updated.status;
    const newAccountId = updated.account_id;

    // If account changed, reverse from old account and apply to new account
    if (oldAccountId !== newAccountId) {
      // Reverse from old account (if was completed)
      if (oldStatus === TransactionStatus.COMPLETED) {
        await this.updateAccountBalance(householdId, oldAccountId, oldAmount, oldType, true);
      }
      // Apply to new account (if now completed)
      if (newStatus === TransactionStatus.COMPLETED) {
        await this.updateAccountBalance(householdId, newAccountId, newAmount, newType, false);
      }
    } else {
      // Same account - handle status or amount/type changes
      if (oldStatus === TransactionStatus.COMPLETED && newStatus !== TransactionStatus.COMPLETED) {
        // Was completed, now not - reverse the transaction
        await this.updateAccountBalance(householdId, oldAccountId, oldAmount, oldType, true);
      } else if (oldStatus !== TransactionStatus.COMPLETED && newStatus === TransactionStatus.COMPLETED) {
        // Was not completed, now is - apply the transaction
        await this.updateAccountBalance(householdId, newAccountId, newAmount, newType, false);
      } else if (oldStatus === TransactionStatus.COMPLETED && newStatus === TransactionStatus.COMPLETED) {
        // Both completed - reverse old and apply new
        await this.updateAccountBalance(householdId, oldAccountId, oldAmount, oldType, true);
        await this.updateAccountBalance(householdId, newAccountId, newAmount, newType, false);
      }
      // If neither was/is completed, no balance change needed
    }

    // Invalidate caches
    await this.cacheService.del(householdId, `transactions:${id}`);
    await this.cacheService.del(householdId, 'transactions:list');
    await this.cacheService.del(householdId, 'transactions:summary');
    // Invalidate dashboard cache
    await this.invalidateDashboardCache(householdId);

    return updated;
  }

  async remove(id: string, householdId: string): Promise<void> {
    const transaction = await this.findOne(id, householdId);
    const accountId = transaction.account_id;
    const wasCompleted = transaction.status === TransactionStatus.COMPLETED;
    
    await this.transactionRepository.softDelete(id);

    // Update account balance by reversing the transaction (only if it was completed)
    if (wasCompleted) {
      await this.updateAccountBalance(
        householdId,
        accountId,
        transaction.amount,
        transaction.transaction_type,
        true, // isReversal = true
      );
    }

    // Invalidate caches
    await this.cacheService.del(householdId, `transactions:${id}`);
    await this.cacheService.del(householdId, 'transactions:list');
    await this.cacheService.del(householdId, 'transactions:summary');
    // Invalidate dashboard cache
    await this.invalidateDashboardCache(householdId);
  }

  async getTransactionSummary(
    householdId: string,
    startDate?: string,
    endDate?: string,
  ): Promise<TransactionSummary> {
    // Create unique cache key based on date filters
    const cacheKey = `transactions:summary:${startDate || 'all'}:${endDate || 'all'}`;

    return this.cacheService.wrap(
      householdId,
      cacheKey,
      async () => {
        const query = this.transactionRepository
          .createQueryBuilderWithHousehold(householdId, 'transaction')
          .andWhere('transaction.status = :status', { status: TransactionStatus.COMPLETED });

        if (startDate) {
          query.andWhere('transaction.date >= :startDate', { startDate });
        }

        if (endDate) {
          query.andWhere('transaction.date <= :endDate', { endDate });
        }

        const transactions = await query.getMany();

        const totalTransactions = transactions.length;
        const totalIncome = transactions
          .filter(t => t.transaction_type === TransactionType.INCOME)
          .reduce((sum, t) => sum + Number(t.amount), 0);
        
        const totalExpenses = transactions
          .filter(t => t.transaction_type === TransactionType.EXPENSE)
          .reduce((sum, t) => sum + Number(t.amount), 0);

        const netAmount = totalIncome - totalExpenses;
        const averageTransactionAmount = totalTransactions > 0 
          ? transactions.reduce((sum, t) => sum + Number(t.amount), 0) / totalTransactions 
          : 0;

        // Group by type
        const transactionsByType = transactions.reduce((acc, transaction) => {
          acc[transaction.transaction_type] = (acc[transaction.transaction_type] || 0) + 1;
          return acc;
        }, {} as Record<TransactionType, number>);

        // Group by status
        const transactionsByStatus = transactions.reduce((acc, transaction) => {
          acc[transaction.status] = (acc[transaction.status] || 0) + 1;
          return acc;
        }, {} as Record<TransactionStatus, number>);

        return {
          totalTransactions,
          totalIncome,
          totalExpenses,
          netAmount,
          averageTransactionAmount,
          transactionsByType,
          transactionsByStatus,
        };
      },
      this.CACHE_TTL,
    );
  }

  async updateStatus(
    id: string,
    householdId: string,
    status: TransactionStatus,
  ): Promise<Transaction> {
    const transaction = await this.findOne(id, householdId);
    transaction.status = status;
    const updated = await this.transactionRepository.saveWithHousehold(householdId, transaction);

    // Invalidate caches
    await this.cacheService.del(householdId, `transactions:${id}`);
    await this.cacheService.del(householdId, 'transactions:list');
    await this.cacheService.del(householdId, 'transactions:summary');

    return updated;
  }

  async duplicateTransaction(
    id: string,
    householdId: string,
    userId: string,
  ): Promise<Transaction> {
    const originalTransaction = await this.findOne(id, householdId);
    
    const duplicateData = {
      ...originalTransaction,
      id: undefined,
      created_at: undefined,
      updated_at: undefined,
      created_by: userId,
      description: `${originalTransaction.description} (Copy)`,
      status: TransactionStatus.PENDING,
    };

    delete duplicateData.id;
    delete duplicateData.created_at;
    delete duplicateData.updated_at;

    const newTransaction = this.transactionRepository.create(duplicateData);
    const saved = await this.transactionRepository.saveWithHousehold(householdId, newTransaction);

    // Invalidate caches
    await this.cacheService.del(householdId, 'transactions:list');
    await this.cacheService.del(householdId, 'transactions:summary');
    // Invalidate dashboard cache
    await this.invalidateDashboardCache(householdId);

    return saved;
  }

  /**
   * Update account balance incrementally based on a transaction
   */
  private async updateAccountBalance(
    householdId: string,
    accountId: string,
    transactionAmount?: number,
    transactionType?: TransactionType,
    isReversal: boolean = false,
  ): Promise<void> {
    const account = await this.accountRepository.findByIdWithHousehold(householdId, accountId);
    if (!account) return;

    // If no transaction details provided, recalculate from scratch
    if (transactionAmount === undefined || transactionType === undefined) {
      await this.recalculateAccountBalance(householdId, accountId);
      return;
    }

    const amount = Number(transactionAmount);
    let balanceChange = 0;

    // Calculate balance change based on transaction type
    if (transactionType === TransactionType.EXPENSE) {
      balanceChange = -Math.abs(amount); // Expenses decrease balance
    } else if (transactionType === TransactionType.INCOME) {
      balanceChange = Math.abs(amount); // Income increases balance
    } else if (transactionType === TransactionType.REFUND) {
      balanceChange = Math.abs(amount); // Refunds increase balance
    } else if (transactionType === TransactionType.ADJUSTMENT) {
      balanceChange = amount; // Adjustments can be positive or negative
    }

    // Reverse the change if this is a deletion/reversal
    if (isReversal) {
      balanceChange = -balanceChange;
    }

    // Update balances
    const currentBalance = Number(account.current_balance) || 0;
    account.current_balance = currentBalance + balanceChange;
    account.available_balance = account.current_balance; // For now, available = current

    await this.accountRepository.saveWithHousehold(householdId, account);

    // Invalidate account cache
    await this.cacheService.del(householdId, 'accounts:list');
    await this.cacheService.del(householdId, `accounts:${accountId}`);
    // Invalidate dashboard cache since balances changed
    await this.invalidateDashboardCache(householdId);
  }

  /**
   * Recalculate account balance from scratch (used for complex updates)
   */
  private async recalculateAccountBalance(householdId: string, accountId: string): Promise<void> {
    const account = await this.accountRepository.findByIdWithHousehold(householdId, accountId);
    if (!account) return;

    // Get initial balance (we'll use the account's opening balance or current if no transactions)
    const transactions = await this.transactionRepository.find({
      where: {
        household_id: householdId,
        account_id: accountId,
        status: TransactionStatus.COMPLETED,
      },
      order: {
        date: 'ASC',
        created_at: 'ASC',
      },
    });

    // If no transactions, keep current balance as is
    if (transactions.length === 0) return;

    // Get the balance before the first transaction (we need to work backwards)
    // For now, we'll recalculate by applying all transactions to current balance
    let calculatedBalance = Number(account.current_balance) || 0;

    // First, reverse all existing transactions to get opening balance
    for (const t of transactions) {
      const amount = Number(t.amount);
      if (t.transaction_type === TransactionType.EXPENSE) {
        calculatedBalance += Math.abs(amount); // Add back expenses
      } else if (t.transaction_type === TransactionType.INCOME) {
        calculatedBalance -= Math.abs(amount); // Remove income
      } else if (t.transaction_type === TransactionType.REFUND) {
        calculatedBalance -= Math.abs(amount); // Remove refunds
      }
    }

    // Now apply all transactions forward
    for (const t of transactions) {
      const amount = Number(t.amount);
      if (t.transaction_type === TransactionType.EXPENSE) {
        calculatedBalance -= Math.abs(amount);
      } else if (t.transaction_type === TransactionType.INCOME) {
        calculatedBalance += Math.abs(amount);
      } else if (t.transaction_type === TransactionType.REFUND) {
        calculatedBalance += Math.abs(amount);
      } else if (t.transaction_type === TransactionType.ADJUSTMENT) {
        calculatedBalance += amount;
      }
    }

    account.current_balance = calculatedBalance;
    account.available_balance = calculatedBalance;
    await this.accountRepository.saveWithHousehold(householdId, account);

    // Invalidate cache
    await this.cacheService.del(householdId, 'accounts:list');
    await this.cacheService.del(householdId, `accounts:${accountId}`);    // Invalidate dashboard cache since balances changed
    await this.invalidateDashboardCache(householdId);  }

  /**
   * Invalidate all dashboard-related caches
   */
  private async invalidateDashboardCache(householdId: string): Promise<void> {
    // Clear all dashboard cache keys
    const periods = ['week', 'month', 'quarter', 'year'];
    for (const period of periods) {
      await this.cacheService.del(householdId, `dashboard:stats:${period}`);
    }
    await this.cacheService.del(householdId, 'dashboard:cashflow');
    await this.cacheService.del(householdId, 'dashboard:recent-activity');
  }
}