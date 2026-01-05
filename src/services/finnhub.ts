/**
 * Finnhub API client for analyst ratings
 */

const FINNHUB_BASE_URL = "https://finnhub.io/api/v1";

export class FinnhubClient {
	constructor(private apiKey: string) {}

	private async request<T>(
		endpoint: string,
		params: Record<string, string> = {},
	): Promise<T> {
		const url = new URL(`${FINNHUB_BASE_URL}/${endpoint}`);
		url.searchParams.set("token", this.apiKey);
		for (const [key, value] of Object.entries(params)) {
			url.searchParams.set(key, value);
		}

		const response = await fetch(url.toString());
		if (!response.ok) {
			throw new Error(`Finnhub API error: ${response.status}`);
		}

		return response.json() as Promise<T>;
	}

	async getAnalystRecommendations(
		symbol: string,
	): Promise<
		Array<{
			buy: number;
			hold: number;
			sell: number;
			strongBuy: number;
			strongSell: number;
			period: string;
		}>
	> {
		return this.request("stock/recommendation", { symbol });
	}

	async getPriceTarget(symbol: string): Promise<{
		lastUpdated?: string;
		symbol?: string;
		targetHigh?: number;
		targetLow?: number;
		targetMean?: number;
		targetMedian?: number;
	}> {
		return this.request("stock/price-target", { symbol });
	}

	async getUpgradesDowngrades(
		symbol: string,
		from?: string,
		to?: string,
	): Promise<
		Array<{
			action: string;
			company: string;
			fromGrade: string;
			toGrade: string;
			gradeTime: string;
		}>
	> {
		const params: Record<string, string> = { symbol };

		if (!from) {
			const date = new Date();
			date.setDate(date.getDate() - 90);
			from = date.toISOString().split("T")[0];
		}
		if (!to) {
			to = new Date().toISOString().split("T")[0];
		}

		params.from = from;
		params.to = to;

		return this.request("stock/upgrade-downgrade", params);
	}
}
