/**
 * Alpaca Trading API client for executing trades
 * Supports both paper and live trading with risk controls
 */

export interface AlpacaConfig {
	apiKey: string;
	secretKey: string;
	paper?: boolean;
	maxOrderValue?: number;
	maxPositionSize?: number;
	allowedSymbols?: string[];
}

export interface Order {
	id: string;
	client_order_id: string;
	symbol: string;
	qty: string;
	filled_qty: string;
	side: "buy" | "sell";
	type: "market" | "limit" | "stop" | "stop_limit";
	status: string;
	limit_price?: string;
	stop_price?: string;
	filled_avg_price?: string;
	time_in_force: string;
	created_at: string;
	submitted_at: string;
	filled_at?: string;
}

export interface Position {
	symbol: string;
	qty: string;
	side: string;
	market_value: string;
	cost_basis: string;
	unrealized_pl: string;
	unrealized_plpc: string;
	current_price: string;
	avg_entry_price: string;
	change_today: string;
}

export interface Account {
	id: string;
	status: string;
	currency: string;
	buying_power: string;
	cash: string;
	portfolio_value: string;
	equity: string;
	last_equity: string;
	long_market_value: string;
	short_market_value: string;
	pattern_day_trader: boolean;
	trading_blocked: boolean;
}

export class TradingError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "TradingError";
	}
}

export class RiskLimitError extends TradingError {
	constructor(message: string) {
		super(message);
		this.name = "RiskLimitError";
	}
}

export class AlpacaClient {
	private baseUrl: string;
	private headers: Record<string, string>;
	private paper: boolean;
	private maxOrderValue: number;
	private maxPositionSize: number;
	private allowedSymbols: string[];

	constructor(config: AlpacaConfig) {
		this.paper = config.paper ?? true;
		this.baseUrl = this.paper
			? "https://paper-api.alpaca.markets"
			: "https://api.alpaca.markets";

		this.headers = {
			"APCA-API-KEY-ID": config.apiKey,
			"APCA-API-SECRET-KEY": config.secretKey,
			"Content-Type": "application/json",
		};

		this.maxOrderValue = config.maxOrderValue ?? 5000;
		this.maxPositionSize = config.maxPositionSize ?? 10000;
		this.allowedSymbols = config.allowedSymbols ?? [];
	}

	private validateSymbol(symbol: string): void {
		if (
			this.allowedSymbols.length > 0 &&
			!this.allowedSymbols.map((s) => s.toUpperCase()).includes(symbol.toUpperCase())
		) {
			throw new RiskLimitError(
				`Symbol ${symbol} not in allowed list. Allowed: ${this.allowedSymbols.join(", ")}`,
			);
		}
	}

	private validateOrderValue(qty: number, price?: number): void {
		if (price && qty * price > this.maxOrderValue) {
			throw new RiskLimitError(
				`Order value $${(qty * price).toFixed(2)} exceeds max $${this.maxOrderValue.toFixed(2)}`,
			);
		}
	}

	private async request<T>(
		method: string,
		endpoint: string,
		body?: Record<string, unknown>,
	): Promise<T> {
		const url = `${this.baseUrl}${endpoint}`;
		const options: RequestInit = {
			method,
			headers: this.headers,
		};

		if (body) {
			options.body = JSON.stringify(body);
		}

		const response = await fetch(url, options);

		if (!response.ok) {
			const errorText = await response.text();
			throw new TradingError(`Alpaca API error: ${response.status} - ${errorText}`);
		}

		// Handle empty responses (like DELETE)
		const text = await response.text();
		if (!text) return {} as T;

		return JSON.parse(text) as T;
	}

	async getAccount(): Promise<{
		account_id: string;
		status: string;
		currency: string;
		buying_power: number;
		cash: number;
		portfolio_value: number;
		equity: number;
		last_equity: number;
		long_market_value: number;
		short_market_value: number;
		pattern_day_trader: boolean;
		trading_blocked: boolean;
		paper: boolean;
	}> {
		const account = await this.request<Account>("GET", "/v2/account");
		return {
			account_id: account.id,
			status: account.status,
			currency: account.currency,
			buying_power: Number.parseFloat(account.buying_power || "0"),
			cash: Number.parseFloat(account.cash || "0"),
			portfolio_value: Number.parseFloat(account.portfolio_value || "0"),
			equity: Number.parseFloat(account.equity || "0"),
			last_equity: Number.parseFloat(account.last_equity || "0"),
			long_market_value: Number.parseFloat(account.long_market_value || "0"),
			short_market_value: Number.parseFloat(account.short_market_value || "0"),
			pattern_day_trader: account.pattern_day_trader,
			trading_blocked: account.trading_blocked,
			paper: this.paper,
		};
	}

	async getPositions(): Promise<
		Array<{
			symbol: string;
			qty: number;
			side: string;
			market_value: number;
			cost_basis: number;
			unrealized_pl: number;
			unrealized_plpc: number;
			current_price: number;
			avg_entry_price: number;
			change_today: number;
		}>
	> {
		const positions = await this.request<Position[]>("GET", "/v2/positions");
		return positions.map((pos) => ({
			symbol: pos.symbol,
			qty: Number.parseFloat(pos.qty || "0"),
			side: pos.side,
			market_value: Number.parseFloat(pos.market_value || "0"),
			cost_basis: Number.parseFloat(pos.cost_basis || "0"),
			unrealized_pl: Number.parseFloat(pos.unrealized_pl || "0"),
			unrealized_plpc: Number.parseFloat(pos.unrealized_plpc || "0"),
			current_price: Number.parseFloat(pos.current_price || "0"),
			avg_entry_price: Number.parseFloat(pos.avg_entry_price || "0"),
			change_today: Number.parseFloat(pos.change_today || "0"),
		}));
	}

	async getPosition(symbol: string): Promise<{
		symbol: string;
		qty: number;
		side: string;
		market_value: number;
		cost_basis: number;
		unrealized_pl: number;
		unrealized_plpc: number;
		current_price: number;
		avg_entry_price: number;
	} | null> {
		try {
			const pos = await this.request<Position>(
				"GET",
				`/v2/positions/${symbol.toUpperCase()}`,
			);
			return {
				symbol: pos.symbol,
				qty: Number.parseFloat(pos.qty || "0"),
				side: pos.side,
				market_value: Number.parseFloat(pos.market_value || "0"),
				cost_basis: Number.parseFloat(pos.cost_basis || "0"),
				unrealized_pl: Number.parseFloat(pos.unrealized_pl || "0"),
				unrealized_plpc: Number.parseFloat(pos.unrealized_plpc || "0"),
				current_price: Number.parseFloat(pos.current_price || "0"),
				avg_entry_price: Number.parseFloat(pos.avg_entry_price || "0"),
			};
		} catch {
			return null;
		}
	}

	private formatOrder(order: Order): {
		order_id: string;
		client_order_id: string;
		symbol: string;
		qty: number;
		filled_qty: number;
		side: string;
		type: string;
		status: string;
		limit_price: number | null;
		stop_price: number | null;
		filled_avg_price: number | null;
		time_in_force: string;
		created_at: string;
		submitted_at: string;
		filled_at: string | null;
	} {
		return {
			order_id: order.id,
			client_order_id: order.client_order_id,
			symbol: order.symbol,
			qty: Number.parseFloat(order.qty || "0"),
			filled_qty: Number.parseFloat(order.filled_qty || "0"),
			side: order.side,
			type: order.type,
			status: order.status,
			limit_price: order.limit_price
				? Number.parseFloat(order.limit_price)
				: null,
			stop_price: order.stop_price
				? Number.parseFloat(order.stop_price)
				: null,
			filled_avg_price: order.filled_avg_price
				? Number.parseFloat(order.filled_avg_price)
				: null,
			time_in_force: order.time_in_force,
			created_at: order.created_at,
			submitted_at: order.submitted_at,
			filled_at: order.filled_at ?? null,
		};
	}

	async placeMarketOrder(
		symbol: string,
		qty: number,
		side: "buy" | "sell",
		timeInForce = "day",
	) {
		this.validateSymbol(symbol);

		const order = await this.request<Order>("POST", "/v2/orders", {
			symbol: symbol.toUpperCase(),
			qty: qty.toString(),
			side,
			type: "market",
			time_in_force: timeInForce,
		});

		return this.formatOrder(order);
	}

	async placeLimitOrder(
		symbol: string,
		qty: number,
		side: "buy" | "sell",
		limitPrice: number,
		timeInForce = "day",
	) {
		this.validateSymbol(symbol);
		this.validateOrderValue(qty, limitPrice);

		const order = await this.request<Order>("POST", "/v2/orders", {
			symbol: symbol.toUpperCase(),
			qty: qty.toString(),
			side,
			type: "limit",
			time_in_force: timeInForce,
			limit_price: limitPrice.toString(),
		});

		return this.formatOrder(order);
	}

	async placeStopOrder(
		symbol: string,
		qty: number,
		side: "buy" | "sell",
		stopPrice: number,
		timeInForce = "day",
	) {
		this.validateSymbol(symbol);

		const order = await this.request<Order>("POST", "/v2/orders", {
			symbol: symbol.toUpperCase(),
			qty: qty.toString(),
			side,
			type: "stop",
			time_in_force: timeInForce,
			stop_price: stopPrice.toString(),
		});

		return this.formatOrder(order);
	}

	async placeStopLimitOrder(
		symbol: string,
		qty: number,
		side: "buy" | "sell",
		stopPrice: number,
		limitPrice: number,
		timeInForce = "day",
	) {
		this.validateSymbol(symbol);
		this.validateOrderValue(qty, limitPrice);

		const order = await this.request<Order>("POST", "/v2/orders", {
			symbol: symbol.toUpperCase(),
			qty: qty.toString(),
			side,
			type: "stop_limit",
			time_in_force: timeInForce,
			stop_price: stopPrice.toString(),
			limit_price: limitPrice.toString(),
		});

		return this.formatOrder(order);
	}

	async getOrder(orderId: string) {
		const order = await this.request<Order>("GET", `/v2/orders/${orderId}`);
		return this.formatOrder(order);
	}

	async getOrders(
		status: "open" | "closed" | "all" = "open",
		limit = 50,
		symbol?: string,
	) {
		let endpoint = `/v2/orders?status=${status}&limit=${limit}`;
		if (symbol) {
			endpoint += `&symbols=${symbol.toUpperCase()}`;
		}

		const orders = await this.request<Order[]>("GET", endpoint);
		return orders.map((o) => this.formatOrder(o));
	}

	async cancelOrder(orderId: string) {
		await this.request("DELETE", `/v2/orders/${orderId}`);
		return { status: "cancelled", order_id: orderId };
	}

	async cancelAllOrders() {
		const result = await this.request<Array<{ id: string; status: number }>>(
			"DELETE",
			"/v2/orders",
		);
		return {
			cancelled_count: result.length,
			statuses: result.map((r) => ({
				order_id: r.id,
				status: r.status === 200 ? "cancelled" : "failed",
			})),
		};
	}

	async closePosition(symbol: string) {
		const order = await this.request<Order>(
			"DELETE",
			`/v2/positions/${symbol.toUpperCase()}`,
		);
		return this.formatOrder(order);
	}

	async closeAllPositions() {
		const result = await this.request<
			Array<{ symbol: string; status: number }>
		>("DELETE", "/v2/positions?cancel_orders=true");
		return {
			closed_count: result.length,
			responses: result.map((r) => ({
				symbol: r.symbol,
				status: r.status === 200 ? "closed" : "failed",
			})),
		};
	}

	isPaper(): boolean {
		return this.paper;
	}

	getConfig() {
		return {
			paper_trading: this.paper,
			max_order_value: this.maxOrderValue,
			max_position_size: this.maxPositionSize,
			allowed_symbols:
				this.allowedSymbols.length > 0
					? this.allowedSymbols
					: "all symbols allowed",
		};
	}
}
