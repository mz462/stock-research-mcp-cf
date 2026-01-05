/**
 * Alpha Vantage API client
 */

const AV_BASE_URL = "https://www.alphavantage.co/query";

export class AlphaVantageClient {
	constructor(private apiKey: string) {}

	private async request<T>(
		fn: string,
		params: Record<string, string | number> = {},
	): Promise<T> {
		const url = new URL(AV_BASE_URL);
		url.searchParams.set("function", fn);
		url.searchParams.set("apikey", this.apiKey);
		for (const [key, value] of Object.entries(params)) {
			url.searchParams.set(key, String(value));
		}

		const response = await fetch(url.toString());
		if (!response.ok) {
			throw new Error(`Alpha Vantage API error: ${response.status}`);
		}

		const data = (await response.json()) as Record<string, unknown>;

		if ("Error Message" in data) {
			throw new Error(`Alpha Vantage API error: ${data["Error Message"]}`);
		}
		if ("Note" in data) {
			throw new Error(`Alpha Vantage rate limit: ${data["Note"]}`);
		}

		return data as T;
	}

	// Core Stock APIs
	async getQuote(symbol: string): Promise<Record<string, string>> {
		const data = await this.request<{ "Global Quote": Record<string, string> }>(
			"GLOBAL_QUOTE",
			{ symbol },
		);
		return data["Global Quote"] || {};
	}

	async getDailyPrices(
		symbol: string,
		outputsize: "compact" | "full" = "compact",
	): Promise<{ "Time Series (Daily)"?: Record<string, Record<string, string>> }> {
		return this.request("TIME_SERIES_DAILY", { symbol, outputsize });
	}

	async getIntradayPrices(
		symbol: string,
		interval = "5min",
		outputsize: "compact" | "full" = "compact",
	): Promise<Record<string, Record<string, Record<string, string>>>> {
		return this.request("TIME_SERIES_INTRADAY", { symbol, interval, outputsize });
	}

	// Fundamental Data
	async getCompanyOverview(symbol: string): Promise<Record<string, string>> {
		return this.request("OVERVIEW", { symbol });
	}

	async getEarnings(symbol: string): Promise<{
		quarterlyEarnings?: Array<Record<string, string>>;
		annualEarnings?: Array<Record<string, string>>;
	}> {
		return this.request("EARNINGS", { symbol });
	}

	// Alpha Intelligence
	async getNewsSentiment(
		tickers: string,
		limit = 50,
	): Promise<{ feed?: Array<Record<string, unknown>> }> {
		return this.request("NEWS_SENTIMENT", { tickers, limit });
	}

	async getInsiderTransactions(symbol: string): Promise<{
		data?: Array<Record<string, string>>;
	}> {
		return this.request("INSIDER_TRANSACTIONS", { symbol });
	}

	// Economic Indicators
	async getFederalFundsRate(): Promise<{
		data?: Array<Record<string, string>>;
	}> {
		return this.request("FEDERAL_FUNDS_RATE");
	}

	async getTreasuryYield(maturity = "10year"): Promise<{
		data?: Array<Record<string, string>>;
	}> {
		return this.request("TREASURY_YIELD", { maturity });
	}

	async getCPI(): Promise<{ data?: Array<Record<string, string>> }> {
		return this.request("CPI");
	}

	async getUnemployment(): Promise<{ data?: Array<Record<string, string>> }> {
		return this.request("UNEMPLOYMENT");
	}

	async getRealGDP(): Promise<{ data?: Array<Record<string, string>> }> {
		return this.request("REAL_GDP");
	}
}
