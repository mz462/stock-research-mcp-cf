import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpAgent } from "agents/mcp";
import { z } from "zod";

import { AlphaVantageClient } from "./services/alpha-vantage";
import { FinnhubClient } from "./services/finnhub";
import { AlpacaClient, TradingError, RiskLimitError } from "./services/alpaca";
import { getOrFetch, CACHE_TTL } from "./services/cache";
import {
	calculateSMA,
	calculateEMA,
	calculateRSI,
	calculateMACD,
	calculateBBands,
	calculateSupportResistance,
	type PriceData,
} from "./utils/calculations";

// Type definitions for Cloudflare bindings
interface Env {
	MCP_OBJECT: DurableObjectNamespace;
	CACHE?: KVNamespace;
	ALPHA_VANTAGE_API_KEY: string;
	FINNHUB_API_KEY: string;
	ALPACA_API_KEY?: string;
	ALPACA_SECRET_KEY?: string;
	ALPACA_PAPER?: string; // "true" or "false"
}

export class StockResearchMCP extends McpAgent<Env> {
	server = new McpServer({
		name: "Stock Research MCP",
		version: "1.0.0",
	});

	private av!: AlphaVantageClient;
	private finnhub!: FinnhubClient;
	private alpaca?: AlpacaClient;

	async init() {
		this.av = new AlphaVantageClient(this.env.ALPHA_VANTAGE_API_KEY);
		this.finnhub = new FinnhubClient(this.env.FINNHUB_API_KEY);

		// Initialize Alpaca if keys are configured
		if (this.env.ALPACA_API_KEY && this.env.ALPACA_SECRET_KEY) {
			this.alpaca = new AlpacaClient({
				apiKey: this.env.ALPACA_API_KEY,
				secretKey: this.env.ALPACA_SECRET_KEY,
				paper: this.env.ALPACA_PAPER !== "false",
			});
		}

		this.registerMarketDataTools();
		this.registerCompanyTools();
		this.registerAnalystTools();
		this.registerSentimentTools();
		this.registerTechnicalTools();
		this.registerMacroTools();
		this.registerTradingTools();
	}

	private registerMarketDataTools() {
		// get_quote tool
		this.server.tool(
			"get_quote",
			{ ticker: z.string().describe("Stock symbol (e.g., 'AAPL', 'MSFT')") },
			async ({ ticker }) => {
				const symbol = ticker.toUpperCase();
				const cacheKey = `quote:${symbol}`;

				const result = await getOrFetch(
					this.env.CACHE,
					cacheKey,
					CACHE_TTL.QUOTE,
					async () => {
						const raw = await this.av.getQuote(symbol);
						return {
							ticker: symbol,
							price: Number.parseFloat(raw["05. price"] || "0"),
							change: Number.parseFloat(raw["09. change"] || "0"),
							change_percent: (raw["10. change percent"] || "0%").replace(
								"%",
								"",
							),
							open: Number.parseFloat(raw["02. open"] || "0"),
							high: Number.parseFloat(raw["03. high"] || "0"),
							low: Number.parseFloat(raw["04. low"] || "0"),
							prev_close: Number.parseFloat(raw["08. previous close"] || "0"),
							volume: Number.parseInt(raw["06. volume"] || "0", 10),
							latest_trading_day: raw["07. latest trading day"] || "",
						};
					},
				);

				return {
					content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
				};
			},
		);

		// get_historical_prices tool
		this.server.tool(
			"get_historical_prices",
			{
				ticker: z.string().describe("Stock symbol (e.g., 'AAPL', 'MSFT')"),
				timeframe: z
					.enum(["1D", "1W", "1M", "3M", "1Y", "5Y"])
					.default("1M")
					.describe("Time range"),
				interval: z
					.enum(["1min", "5min", "15min", "30min", "60min", "1day"])
					.default("1day")
					.describe("Data interval"),
			},
			async ({ ticker, timeframe, interval }) => {
				const symbol = ticker.toUpperCase();
				const cacheKey = `historical:${symbol}:${timeframe}:${interval}`;

				const result = await getOrFetch(
					this.env.CACHE,
					cacheKey,
					CACHE_TTL.QUOTE,
					async () => {
						const outputsize =
							timeframe === "1Y" || timeframe === "5Y" ? "full" : "compact";

						let timeSeries: Record<string, Record<string, string>> = {};

						if (interval === "1day") {
							const raw = await this.av.getDailyPrices(
								symbol,
								outputsize as "compact" | "full",
							);
							timeSeries = raw["Time Series (Daily)"] || {};
						} else {
							const raw = await this.av.getIntradayPrices(
								symbol,
								interval,
								outputsize as "compact" | "full",
							);
							timeSeries = raw[`Time Series (${interval})`] || {};
						}

						const candles = Object.entries(timeSeries)
							.sort(([a], [b]) => b.localeCompare(a))
							.map(([date, values]) => ({
								date,
								open: Number.parseFloat(values["1. open"] || "0"),
								high: Number.parseFloat(values["2. high"] || "0"),
								low: Number.parseFloat(values["3. low"] || "0"),
								close: Number.parseFloat(values["4. close"] || "0"),
								volume: Number.parseInt(values["5. volume"] || "0", 10),
							}));

						const limits: Record<string, number> = {
							"1D": 1,
							"1W": 5,
							"1M": 22,
							"3M": 66,
							"1Y": 252,
							"5Y": 1260,
						};

						return {
							ticker: symbol,
							timeframe,
							interval,
							candles: candles.slice(0, limits[timeframe] || 22),
						};
					},
				);

				return {
					content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
				};
			},
		);
	}

	private registerCompanyTools() {
		// get_company_profile tool
		this.server.tool(
			"get_company_profile",
			{ ticker: z.string().describe("Stock symbol (e.g., 'AAPL', 'MSFT')") },
			async ({ ticker }) => {
				const symbol = ticker.toUpperCase();
				const cacheKey = `profile:${symbol}`;

				const result = await getOrFetch(
					this.env.CACHE,
					cacheKey,
					CACHE_TTL.PROFILE,
					async () => {
						const raw = await this.av.getCompanyOverview(symbol);
						return {
							ticker: symbol,
							name: raw.Name || "",
							description: raw.Description || "",
							sector: raw.Sector || "",
							industry: raw.Industry || "",
							exchange: raw.Exchange || "",
							market_cap: Number.parseInt(raw.MarketCapitalization || "0", 10),
							employees: raw.FullTimeEmployees
								? Number.parseInt(raw.FullTimeEmployees, 10)
								: null,
							website: raw.OfficialSite || "",
							ipo_date: raw.IPODate || "",
							country: raw.Country || "",
							currency: raw.Currency || "",
						};
					},
				);

				return {
					content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
				};
			},
		);

		// get_financials tool
		this.server.tool(
			"get_financials",
			{ ticker: z.string().describe("Stock symbol (e.g., 'AAPL', 'MSFT')") },
			async ({ ticker }) => {
				const symbol = ticker.toUpperCase();
				const cacheKey = `financials:${symbol}`;

				const result = await getOrFetch(
					this.env.CACHE,
					cacheKey,
					CACHE_TTL.FUNDAMENTALS,
					async () => {
						const raw = await this.av.getCompanyOverview(symbol);

						const safeFloat = (val: string | undefined): number | null => {
							if (!val || val === "None" || val === "") return null;
							const num = Number.parseFloat(val);
							return Number.isNaN(num) ? null : num;
						};

						const grossProfit = safeFloat(raw.GrossProfitTTM);
						const revenue = safeFloat(raw.RevenueTTM);
						let grossMargin: number | null = null;
						if (grossProfit && revenue && revenue > 0) {
							grossMargin = Math.round((grossProfit / revenue) * 10000) / 10000;
						}

						return {
							ticker: symbol,
							pe_ratio: safeFloat(raw.PERatio),
							forward_pe: safeFloat(raw.ForwardPE),
							peg_ratio: safeFloat(raw.PEGRatio),
							pb_ratio: safeFloat(raw.PriceToBookRatio),
							ps_ratio: safeFloat(raw.PriceToSalesRatioTTM),
							ev_ebitda: safeFloat(raw.EVToEBITDA),
							ev_revenue: safeFloat(raw.EVToRevenue),
							gross_margin: grossMargin,
							operating_margin: safeFloat(raw.OperatingMarginTTM),
							profit_margin: safeFloat(raw.ProfitMargin),
							roe: safeFloat(raw.ReturnOnEquityTTM),
							roa: safeFloat(raw.ReturnOnAssetsTTM),
							revenue_growth_yoy: safeFloat(raw.QuarterlyRevenueGrowthYOY),
							earnings_growth_yoy: safeFloat(raw.QuarterlyEarningsGrowthYOY),
							dividend_yield: safeFloat(raw.DividendYield),
							dividend_per_share: safeFloat(raw.DividendPerShare),
							payout_ratio: safeFloat(raw.PayoutRatio),
							beta: safeFloat(raw.Beta),
							"52_week_high": safeFloat(raw["52WeekHigh"]),
							"52_week_low": safeFloat(raw["52WeekLow"]),
							"50_day_ma": safeFloat(raw["50DayMovingAverage"]),
							"200_day_ma": safeFloat(raw["200DayMovingAverage"]),
							shares_outstanding: safeFloat(raw.SharesOutstanding),
							eps: safeFloat(raw.EPS),
							book_value: safeFloat(raw.BookValue),
						};
					},
				);

				return {
					content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
				};
			},
		);

		// get_earnings tool
		this.server.tool(
			"get_earnings",
			{ ticker: z.string().describe("Stock symbol (e.g., 'AAPL', 'MSFT')") },
			async ({ ticker }) => {
				const symbol = ticker.toUpperCase();
				const cacheKey = `earnings:${symbol}`;

				const result = await getOrFetch(
					this.env.CACHE,
					cacheKey,
					CACHE_TTL.FUNDAMENTALS,
					async () => {
						const raw = await this.av.getEarnings(symbol);
						const quarterly = raw.quarterlyEarnings || [];
						const annual = raw.annualEarnings || [];

						const safeEps = (val: string | undefined): number | null => {
							if (!val || val === "None" || val === "") return null;
							const num = Number.parseFloat(val);
							return Number.isNaN(num) ? null : num;
						};

						const recentQuarters = quarterly.slice(0, 8).map((q) => {
							const reported = safeEps(q.reportedEPS);
							const estimated = safeEps(q.estimatedEPS);
							let surprise: number | null = null;
							let surprisePct: number | null = null;

							if (
								reported !== null &&
								estimated !== null &&
								estimated !== 0
							) {
								surprise =
									Math.round((reported - estimated) * 10000) / 10000;
								surprisePct =
									Math.round((surprise / Math.abs(estimated)) * 10000) / 100;
							}

							return {
								fiscal_date: q.fiscalDateEnding || "",
								reported_date: q.reportedDate || "",
								eps_estimate: estimated,
								eps_actual: reported,
								surprise,
								surprise_percent: surprisePct,
							};
						});

						return {
							ticker: symbol,
							recent_quarters: recentQuarters,
							annual_earnings: annual.slice(0, 5).map((a) => ({
								fiscal_year: a.fiscalDateEnding?.substring(0, 4) || "",
								eps: safeEps(a.reportedEPS),
							})),
						};
					},
				);

				return {
					content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
				};
			},
		);
	}

	private registerAnalystTools() {
		// get_analyst_ratings tool
		this.server.tool(
			"get_analyst_ratings",
			{ ticker: z.string().describe("Stock symbol (e.g., 'AAPL', 'MSFT')") },
			async ({ ticker }) => {
				const symbol = ticker.toUpperCase();
				const cacheKey = `analysts:${symbol}`;

				const result = await getOrFetch(
					this.env.CACHE,
					cacheKey,
					CACHE_TTL.ANALYSTS,
					async () => {
						let recommendations: Awaited<
							ReturnType<FinnhubClient["getAnalystRecommendations"]>
						> = [];
						let priceTarget: Awaited<
							ReturnType<FinnhubClient["getPriceTarget"]>
						> = {};
						let upgrades: Awaited<
							ReturnType<FinnhubClient["getUpgradesDowngrades"]>
						> = [];

						try {
							recommendations =
								await this.finnhub.getAnalystRecommendations(symbol);
						} catch {
							// Ignore
						}

						try {
							priceTarget = await this.finnhub.getPriceTarget(symbol);
						} catch {
							// Premium feature, gracefully handle 403
						}

						try {
							upgrades = await this.finnhub.getUpgradesDowngrades(symbol);
						} catch {
							// Ignore
						}

						const latest = recommendations[0] || {
							buy: 0,
							hold: 0,
							sell: 0,
							strongBuy: 0,
							strongSell: 0,
						};

						const buyCount = (latest.buy || 0) + (latest.strongBuy || 0);
						const holdCount = latest.hold || 0;
						const sellCount = (latest.sell || 0) + (latest.strongSell || 0);
						const total = buyCount + holdCount + sellCount;

						let consensus = "no_data";
						if (total > 0) {
							if (buyCount / total > 0.6) consensus = "strong_buy";
							else if (buyCount / total > 0.4) consensus = "buy";
							else if (sellCount / total > 0.6) consensus = "strong_sell";
							else if (sellCount / total > 0.4) consensus = "sell";
							else consensus = "hold";
						}

						const recentChanges = upgrades.slice(0, 10).map((change) => ({
							date: change.gradeTime?.substring(0, 10) || "",
							firm: change.company || "",
							action: change.action || "",
							from_rating: change.fromGrade || "",
							to_rating: change.toGrade || "",
						}));

						return {
							ticker: symbol,
							consensus,
							buy_count: buyCount,
							hold_count: holdCount,
							sell_count: sellCount,
							total_analysts: total,
							strong_buy: latest.strongBuy || 0,
							strong_sell: latest.strongSell || 0,
							price_target_avg: priceTarget.targetMean ?? null,
							price_target_high: priceTarget.targetHigh ?? null,
							price_target_low: priceTarget.targetLow ?? null,
							price_target_median: priceTarget.targetMedian ?? null,
							recent_changes: recentChanges,
						};
					},
				);

				return {
					content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
				};
			},
		);
	}

	private registerSentimentTools() {
		// get_news_sentiment tool
		this.server.tool(
			"get_news_sentiment",
			{
				ticker: z.string().describe("Stock symbol (e.g., 'AAPL', 'MSFT')"),
				limit: z
					.number()
					.default(20)
					.describe("Maximum number of articles to return"),
			},
			async ({ ticker, limit }) => {
				const symbol = ticker.toUpperCase();
				const cacheKey = `news:${symbol}:${limit}`;

				const result = await getOrFetch(
					this.env.CACHE,
					cacheKey,
					CACHE_TTL.NEWS,
					async () => {
						const raw = await this.av.getNewsSentiment(symbol, limit);
						const feed = raw.feed || [];

						const articles: Array<{
							title: string;
							source: string;
							url: string;
							published: string;
							summary: string;
							sentiment: string;
							sentiment_score: number;
							relevance: number;
						}> = [];
						const sentimentScores: number[] = [];

						for (const article of feed.slice(0, limit)) {
							const tickerSentiments =
								(article.ticker_sentiment as Array<{
									ticker: string;
									ticker_sentiment_score: string;
									relevance_score: string;
								}>) || [];
							const tickerSentiment = tickerSentiments.find(
								(ts) => ts.ticker?.toUpperCase() === symbol,
							);

							const score = tickerSentiment
								? Number.parseFloat(tickerSentiment.ticker_sentiment_score || "0")
								: 0;
							sentimentScores.push(score);

							let sentimentLabel = "neutral";
							if (score > 0.25) sentimentLabel = "positive";
							else if (score < -0.25) sentimentLabel = "negative";

							articles.push({
								title: (article.title as string) || "",
								source: (article.source as string) || "",
								url: (article.url as string) || "",
								published: (article.time_published as string) || "",
								summary: ((article.summary as string) || "").substring(0, 500),
								sentiment: sentimentLabel,
								sentiment_score: score,
								relevance: tickerSentiment
									? Number.parseFloat(tickerSentiment.relevance_score || "0")
									: 0,
							});
						}

						const avgSentiment = sentimentScores.length
							? sentimentScores.reduce((a, b) => a + b, 0) /
								sentimentScores.length
							: 0;

						let overall = "neutral";
						if (avgSentiment > 0.15) overall = "bullish";
						else if (avgSentiment < -0.15) overall = "bearish";

						return {
							ticker: symbol,
							overall_sentiment: overall,
							average_score: Math.round(avgSentiment * 1000) / 1000,
							article_count: articles.length,
							positive_count: sentimentScores.filter((s) => s > 0.25).length,
							neutral_count: sentimentScores.filter(
								(s) => s >= -0.25 && s <= 0.25,
							).length,
							negative_count: sentimentScores.filter((s) => s < -0.25).length,
							articles,
						};
					},
				);

				return {
					content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
				};
			},
		);

		// get_insider_trades tool
		this.server.tool(
			"get_insider_trades",
			{ ticker: z.string().describe("Stock symbol (e.g., 'AAPL', 'MSFT')") },
			async ({ ticker }) => {
				const symbol = ticker.toUpperCase();
				const cacheKey = `insiders:${symbol}`;

				const result = await getOrFetch(
					this.env.CACHE,
					cacheKey,
					CACHE_TTL.NEWS,
					async () => {
						const raw = await this.av.getInsiderTransactions(symbol);
						const transactionsRaw = raw.data || [];

						const safeFloat = (val: string | undefined): number | null => {
							if (!val || val === "None" || val === "") return null;
							const num = Number.parseFloat(val);
							return Number.isNaN(num) ? null : num;
						};

						const safeInt = (val: string | undefined): number => {
							if (!val || val === "None" || val === "") return 0;
							const num = Number.parseInt(val, 10);
							return Number.isNaN(num) ? 0 : Math.floor(num);
						};

						let totalBought = 0;
						let totalSold = 0;

						const transactions = transactionsRaw.slice(0, 50).map((t) => {
							const shares = safeInt(t.shares);
							const acquisition = t.acquisition_or_disposition || "";

							if (acquisition === "A") totalBought += shares;
							else if (acquisition === "D") totalSold += shares;

							const name =
								t.executive_name || t.ownerName || t.name || "";
							const title =
								t.executive_title || t.ownerTitle || t.title || "";

							return {
								name,
								title,
								transaction_date:
									t.transaction_date || t.transactionDate || "",
								transaction_type: acquisition === "A" ? "buy" : "sell",
								shares,
								value: safeFloat(t.value),
								security_type: t.security_type || t.securityType || "",
							};
						});

						const net = totalBought - totalSold;
						let sentiment = "neutral";
						if (net > 0) sentiment = "buying";
						else if (net < 0) sentiment = "selling";

						return {
							ticker: symbol,
							net_insider_sentiment: sentiment,
							total_bought: totalBought,
							total_sold: totalSold,
							net_shares: net,
							transaction_count: transactions.length,
							transactions: transactions.slice(0, 20),
						};
					},
				);

				return {
					content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
				};
			},
		);
	}

	private registerTechnicalTools() {
		// get_technical_indicators tool
		this.server.tool(
			"get_technical_indicators",
			{
				ticker: z.string().describe("Stock symbol (e.g., 'AAPL', 'MSFT')"),
				indicators: z
					.array(z.enum(["sma", "ema", "rsi", "macd", "bbands"]))
					.optional()
					.describe("List of indicators to fetch"),
			},
			async ({ ticker, indicators }) => {
				const symbol = ticker.toUpperCase();
				const indicatorList = indicators || ["sma", "ema", "rsi", "macd", "bbands"];
				const cacheKey = `technicals:${symbol}:${indicatorList.sort().join(",")}`;

				const result = await getOrFetch(
					this.env.CACHE,
					cacheKey,
					CACHE_TTL.TECHNICALS,
					async () => {
						const output: Record<string, unknown> = { ticker: symbol };

						// Get historical prices
						let closes: number[] = [];
						let priceError: string | null = null;

						try {
							const daily = await this.av.getDailyPrices(symbol, "compact");
							const timeSeries = daily["Time Series (Daily)"] || {};

							closes = Object.entries(timeSeries)
								.sort(([a], [b]) => b.localeCompare(a))
								.map(([, v]) => Number.parseFloat(v["4. close"] || "0"));

							if (!closes.length) {
								priceError = "Empty time series in response";
							}
						} catch (e) {
							priceError = e instanceof Error ? e.message : String(e);
						}

						// Need more data for SMA200
						if (
							indicatorList.includes("sma") &&
							closes.length < 200 &&
							closes.length > 0
						) {
							try {
								const daily = await this.av.getDailyPrices(symbol, "full");
								const timeSeries = daily["Time Series (Daily)"] || {};
								closes = Object.entries(timeSeries)
									.sort(([a], [b]) => b.localeCompare(a))
									.map(([, v]) => Number.parseFloat(v["4. close"] || "0"))
									.slice(0, 250);
							} catch {
								// Keep what we have
							}
						}

						if (closes.length >= 20) {
							if (indicatorList.includes("sma")) {
								output.sma = {
									sma_20: closes.length >= 20 ? calculateSMA(closes, 20) : null,
									sma_50: closes.length >= 50 ? calculateSMA(closes, 50) : null,
									sma_200:
										closes.length >= 200 ? calculateSMA(closes, 200) : null,
								};
							}

							if (indicatorList.includes("ema")) {
								output.ema = {
									ema_12: closes.length >= 12 ? calculateEMA(closes, 12) : null,
									ema_26: closes.length >= 26 ? calculateEMA(closes, 26) : null,
								};
							}

							if (indicatorList.includes("rsi")) {
								const rsiValue =
									closes.length >= 15 ? calculateRSI(closes, 14) : null;
								let rsiSignal = "unknown";
								if (rsiValue !== null) {
									if (rsiValue > 70) rsiSignal = "overbought";
									else if (rsiValue < 30) rsiSignal = "oversold";
									else rsiSignal = "neutral";
								}
								output.rsi = { rsi_14: rsiValue, signal: rsiSignal };
							}

							if (indicatorList.includes("macd")) {
								const macdData =
									closes.length >= 35
										? calculateMACD(closes)
										: { macd: null, signal: null, histogram: null };
								let macdTrend = "unknown";
								if (macdData.macd !== null && macdData.signal !== null) {
									macdTrend =
										macdData.macd > macdData.signal ? "bullish" : "bearish";
								}
								output.macd = { ...macdData, trend: macdTrend };
							}

							if (indicatorList.includes("bbands")) {
								output.bbands =
									closes.length >= 20
										? calculateBBands(closes, 20)
										: { upper: null, middle: null, lower: null };
							}
						} else {
							const errorMsg = priceError || "No price data available";
							for (const ind of indicatorList) {
								output[ind] = { error: errorMsg };
							}
						}

						// Overall trend
						output.trend = this.determineTrend(output);

						return output;
					},
				);

				return {
					content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
				};
			},
		);

		// get_support_resistance tool
		this.server.tool(
			"get_support_resistance",
			{
				ticker: z.string().describe("Stock symbol (e.g., 'AAPL', 'MSFT')"),
				lookback_days: z
					.number()
					.default(60)
					.describe("Number of days to analyze"),
			},
			async ({ ticker, lookback_days }) => {
				const symbol = ticker.toUpperCase();
				const cacheKey = `support_resistance:${symbol}:${lookback_days}`;

				const result = await getOrFetch(
					this.env.CACHE,
					cacheKey,
					CACHE_TTL.TECHNICALS,
					async () => {
						const raw = await this.av.getDailyPrices(symbol, "compact");
						const timeSeries = raw["Time Series (Daily)"] || {};

						const prices: PriceData[] = Object.entries(timeSeries)
							.sort(([a], [b]) => b.localeCompare(a))
							.slice(0, lookback_days)
							.map(([, v]) => ({
								high: Number.parseFloat(v["2. high"] || "0"),
								low: Number.parseFloat(v["3. low"] || "0"),
								close: Number.parseFloat(v["4. close"] || "0"),
							}));

						if (!prices.length) {
							return { ticker: symbol, error: "No price data available" };
						}

						const currentPrice = prices[0].close;
						const { support, resistance } = calculateSupportResistance(prices);

						const nearestSupport =
							support.filter((s) => s < currentPrice)[0] ?? null;
						const nearestResistance =
							resistance.filter((r) => r > currentPrice)[0] ?? null;

						let position = "unknown";
						if (nearestSupport !== null && nearestResistance !== null) {
							const rangeSize = nearestResistance - nearestSupport;
							const positionInRange =
								rangeSize > 0
									? (currentPrice - nearestSupport) / rangeSize
									: 0.5;

							if (positionInRange < 0.2) position = "near_support";
							else if (positionInRange > 0.8) position = "near_resistance";
							else position = "mid_range";
						}

						return {
							ticker: symbol,
							current_price: currentPrice,
							support_levels: support.slice(0, 5),
							resistance_levels: resistance.slice(0, 5),
							nearest_support: nearestSupport,
							nearest_resistance: nearestResistance,
							current_position: position,
							lookback_days,
						};
					},
				);

				return {
					content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
				};
			},
		);
	}

	private registerMacroTools() {
		// get_macro_context tool
		this.server.tool("get_macro_context", {}, async () => {
			const cacheKey = "macro:context";

			const result = await getOrFetch(
				this.env.CACHE,
				cacheKey,
				CACHE_TTL.MACRO,
				async () => {
					const output: Record<string, unknown> = {};

					// Federal Funds Rate
					try {
						const fedData = await this.av.getFederalFundsRate();
						const fedSeries = fedData.data || [];
						if (fedSeries.length) {
							output.fed_funds_rate = Number.parseFloat(
								fedSeries[0].value || "0",
							);
							output.fed_funds_date = fedSeries[0].date || "";
						}
					} catch (e) {
						output.fed_funds_rate_error =
							e instanceof Error ? e.message : String(e);
					}

					// Treasury Yields
					try {
						const [tenYear, twoYear] = await Promise.all([
							this.av.getTreasuryYield("10year"),
							this.av.getTreasuryYield("2year"),
						]);

						const tenSeries = tenYear.data || [];
						const twoSeries = twoYear.data || [];

						if (tenSeries.length) {
							output.ten_year_yield = Number.parseFloat(
								tenSeries[0].value || "0",
							);
						}
						if (twoSeries.length) {
							output.two_year_yield = Number.parseFloat(
								twoSeries[0].value || "0",
							);
						}

						if (output.ten_year_yield && output.two_year_yield) {
							const spread =
								(output.ten_year_yield as number) -
								(output.two_year_yield as number);
							output.yield_spread = Math.round(spread * 100) / 100;
							if (spread < 0) output.yield_curve = "inverted";
							else if (spread < 0.25) output.yield_curve = "flat";
							else output.yield_curve = "normal";
						}
					} catch (e) {
						output.treasury_error = e instanceof Error ? e.message : String(e);
					}

					// GDP
					try {
						const gdpData = await this.av.getRealGDP();
						const gdpSeries = gdpData.data || [];
						if (gdpSeries.length >= 2) {
							const currentGdp = Number.parseFloat(gdpSeries[0].value || "0");
							const prevGdp = Number.parseFloat(gdpSeries[1].value || "0");
							if (prevGdp > 0) {
								const gdpGrowth = ((currentGdp - prevGdp) / prevGdp) * 100;
								output.gdp_growth_qoq = Math.round(gdpGrowth * 100) / 100;
							}
							output.gdp_latest = currentGdp;
							output.gdp_date = gdpSeries[0].date || "";
						}
					} catch (e) {
						output.gdp_error = e instanceof Error ? e.message : String(e);
					}

					// Unemployment
					try {
						const unempData = await this.av.getUnemployment();
						const unempSeries = unempData.data || [];
						if (unempSeries.length) {
							output.unemployment_rate = Number.parseFloat(
								unempSeries[0].value || "0",
							);
							output.unemployment_date = unempSeries[0].date || "";
						}
					} catch (e) {
						output.unemployment_error =
							e instanceof Error ? e.message : String(e);
					}

					// CPI / Inflation
					try {
						const cpiData = await this.av.getCPI();
						const cpiSeries = cpiData.data || [];
						if (cpiSeries.length >= 13) {
							const currentCpi = Number.parseFloat(cpiSeries[0].value || "0");
							const yearAgoCpi = Number.parseFloat(cpiSeries[12].value || "0");
							if (yearAgoCpi > 0) {
								const inflationYoy =
									((currentCpi - yearAgoCpi) / yearAgoCpi) * 100;
								output.cpi_yoy = Math.round(inflationYoy * 100) / 100;
							}
							output.cpi_latest = currentCpi;
							output.cpi_date = cpiSeries[0].date || "";
						}
					} catch (e) {
						output.cpi_error = e instanceof Error ? e.message : String(e);
					}

					// Market environment assessment
					output.environment = this.assessMarketEnvironment(output);

					return output;
				},
			);

			return {
				content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
			};
		});
	}

	private registerTradingTools() {
		// get_trading_account tool
		this.server.tool("get_trading_account", {}, async () => {
			if (!this.alpaca) {
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({ error: "Alpaca API keys not configured" }),
						},
					],
				};
			}

			try {
				const account = await this.alpaca.getAccount();
				return {
					content: [{ type: "text", text: JSON.stringify(account, null, 2) }],
				};
			} catch (e) {
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({
								error: e instanceof Error ? e.message : String(e),
							}),
						},
					],
				};
			}
		});

		// get_positions tool
		this.server.tool("get_positions", {}, async () => {
			if (!this.alpaca) {
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({ error: "Alpaca API keys not configured" }),
						},
					],
				};
			}

			try {
				const positions = await this.alpaca.getPositions();
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(
								{
									positions,
									count: positions.length,
									paper: this.alpaca.isPaper(),
								},
								null,
								2,
							),
						},
					],
				};
			} catch (e) {
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({
								error: e instanceof Error ? e.message : String(e),
							}),
						},
					],
				};
			}
		});

		// get_position tool
		this.server.tool(
			"get_position",
			{ symbol: z.string().describe("Stock symbol (e.g., 'AAPL')") },
			async ({ symbol }) => {
				if (!this.alpaca) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({ error: "Alpaca API keys not configured" }),
							},
						],
					};
				}

				try {
					const position = await this.alpaca.getPosition(symbol);
					if (position) {
						return {
							content: [
								{
									type: "text",
									text: JSON.stringify(
										{ position, paper: this.alpaca.isPaper() },
										null,
										2,
									),
								},
							],
						};
					}
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({
									position: null,
									message: `No position in ${symbol.toUpperCase()}`,
								}),
							},
						],
					};
				} catch (e) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({
									error: e instanceof Error ? e.message : String(e),
								}),
							},
						],
					};
				}
			},
		);

		// place_market_order tool
		this.server.tool(
			"place_market_order",
			{
				symbol: z.string().describe("Stock symbol (e.g., 'AAPL')"),
				qty: z.number().describe("Number of shares to trade"),
				side: z.enum(["buy", "sell"]).describe("'buy' or 'sell'"),
				time_in_force: z
					.enum(["day", "gtc", "ioc", "fok"])
					.default("day")
					.describe("Order duration"),
			},
			async ({ symbol, qty, side, time_in_force }) => {
				if (!this.alpaca) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({ error: "Alpaca API keys not configured" }),
							},
						],
					};
				}

				try {
					const order = await this.alpaca.placeMarketOrder(
						symbol,
						qty,
						side,
						time_in_force,
					);
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										order,
										paper: this.alpaca.isPaper(),
										warning: this.alpaca.isPaper()
											? "PAPER TRADING"
											: "LIVE TRADING",
									},
									null,
									2,
								),
							},
						],
					};
				} catch (e) {
					const errorType =
						e instanceof RiskLimitError ? "risk_limit" : "trading_error";
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({
									error: e instanceof Error ? e.message : String(e),
									type: errorType,
								}),
							},
						],
					};
				}
			},
		);

		// place_limit_order tool
		this.server.tool(
			"place_limit_order",
			{
				symbol: z.string().describe("Stock symbol"),
				qty: z.number().describe("Number of shares"),
				side: z.enum(["buy", "sell"]),
				limit_price: z.number().describe("Limit price"),
				time_in_force: z.enum(["day", "gtc", "ioc", "fok"]).default("day"),
			},
			async ({ symbol, qty, side, limit_price, time_in_force }) => {
				if (!this.alpaca) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({ error: "Alpaca API keys not configured" }),
							},
						],
					};
				}

				try {
					const order = await this.alpaca.placeLimitOrder(
						symbol,
						qty,
						side,
						limit_price,
						time_in_force,
					);
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										order,
										paper: this.alpaca.isPaper(),
										warning: this.alpaca.isPaper()
											? "PAPER TRADING"
											: "LIVE TRADING",
									},
									null,
									2,
								),
							},
						],
					};
				} catch (e) {
					const errorType =
						e instanceof RiskLimitError ? "risk_limit" : "trading_error";
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({
									error: e instanceof Error ? e.message : String(e),
									type: errorType,
								}),
							},
						],
					};
				}
			},
		);

		// place_stop_order tool
		this.server.tool(
			"place_stop_order",
			{
				symbol: z.string().describe("Stock symbol"),
				qty: z.number().describe("Number of shares"),
				side: z.enum(["buy", "sell"]),
				stop_price: z.number().describe("Stop trigger price"),
				time_in_force: z.enum(["day", "gtc"]).default("day"),
			},
			async ({ symbol, qty, side, stop_price, time_in_force }) => {
				if (!this.alpaca) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({ error: "Alpaca API keys not configured" }),
							},
						],
					};
				}

				try {
					const order = await this.alpaca.placeStopOrder(
						symbol,
						qty,
						side,
						stop_price,
						time_in_force,
					);
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										order,
										paper: this.alpaca.isPaper(),
										warning: this.alpaca.isPaper()
											? "PAPER TRADING"
											: "LIVE TRADING",
									},
									null,
									2,
								),
							},
						],
					};
				} catch (e) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({
									error: e instanceof Error ? e.message : String(e),
								}),
							},
						],
					};
				}
			},
		);

		// place_stop_limit_order tool
		this.server.tool(
			"place_stop_limit_order",
			{
				symbol: z.string().describe("Stock symbol"),
				qty: z.number().describe("Number of shares"),
				side: z.enum(["buy", "sell"]),
				stop_price: z.number().describe("Stop trigger price"),
				limit_price: z.number().describe("Limit price after trigger"),
				time_in_force: z.enum(["day", "gtc"]).default("day"),
			},
			async ({ symbol, qty, side, stop_price, limit_price, time_in_force }) => {
				if (!this.alpaca) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({ error: "Alpaca API keys not configured" }),
							},
						],
					};
				}

				try {
					const order = await this.alpaca.placeStopLimitOrder(
						symbol,
						qty,
						side,
						stop_price,
						limit_price,
						time_in_force,
					);
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										order,
										paper: this.alpaca.isPaper(),
										warning: this.alpaca.isPaper()
											? "PAPER TRADING"
											: "LIVE TRADING",
									},
									null,
									2,
								),
							},
						],
					};
				} catch (e) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({
									error: e instanceof Error ? e.message : String(e),
								}),
							},
						],
					};
				}
			},
		);

		// get_order tool
		this.server.tool(
			"get_order",
			{ order_id: z.string().describe("The order ID") },
			async ({ order_id }) => {
				if (!this.alpaca) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({ error: "Alpaca API keys not configured" }),
							},
						],
					};
				}

				try {
					const order = await this.alpaca.getOrder(order_id);
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{ order, paper: this.alpaca.isPaper() },
									null,
									2,
								),
							},
						],
					};
				} catch (e) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({
									error: e instanceof Error ? e.message : String(e),
								}),
							},
						],
					};
				}
			},
		);

		// get_orders tool
		this.server.tool(
			"get_orders",
			{
				status: z
					.enum(["open", "closed", "all"])
					.default("open")
					.describe("Filter by status"),
				limit: z.number().default(50).describe("Max orders to return"),
				symbol: z.string().optional().describe("Filter by symbol"),
			},
			async ({ status, limit, symbol }) => {
				if (!this.alpaca) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({ error: "Alpaca API keys not configured" }),
							},
						],
					};
				}

				try {
					const orders = await this.alpaca.getOrders(status, limit, symbol);
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										orders,
										count: orders.length,
										paper: this.alpaca.isPaper(),
									},
									null,
									2,
								),
							},
						],
					};
				} catch (e) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({
									error: e instanceof Error ? e.message : String(e),
								}),
							},
						],
					};
				}
			},
		);

		// cancel_order tool
		this.server.tool(
			"cancel_order",
			{ order_id: z.string().describe("The order ID to cancel") },
			async ({ order_id }) => {
				if (!this.alpaca) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({ error: "Alpaca API keys not configured" }),
							},
						],
					};
				}

				try {
					const result = await this.alpaca.cancelOrder(order_id);
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{ ...result, paper: this.alpaca.isPaper() },
									null,
									2,
								),
							},
						],
					};
				} catch (e) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({
									error: e instanceof Error ? e.message : String(e),
								}),
							},
						],
					};
				}
			},
		);

		// cancel_all_orders tool
		this.server.tool("cancel_all_orders", {}, async () => {
			if (!this.alpaca) {
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({ error: "Alpaca API keys not configured" }),
						},
					],
				};
			}

			try {
				const result = await this.alpaca.cancelAllOrders();
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(
								{
									...result,
									paper: this.alpaca.isPaper(),
									warning: "All open orders have been cancelled",
								},
								null,
								2,
							),
						},
					],
				};
			} catch (e) {
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({
								error: e instanceof Error ? e.message : String(e),
							}),
						},
					],
				};
			}
		});

		// close_position tool
		this.server.tool(
			"close_position",
			{ symbol: z.string().describe("Symbol to close position for") },
			async ({ symbol }) => {
				if (!this.alpaca) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({ error: "Alpaca API keys not configured" }),
							},
						],
					};
				}

				try {
					const order = await this.alpaca.closePosition(symbol);
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										order,
										paper: this.alpaca.isPaper(),
										warning: this.alpaca.isPaper()
											? "PAPER TRADING"
											: "LIVE TRADING",
									},
									null,
									2,
								),
							},
						],
					};
				} catch (e) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({
									error: e instanceof Error ? e.message : String(e),
								}),
							},
						],
					};
				}
			},
		);

		// close_all_positions tool
		this.server.tool("close_all_positions", {}, async () => {
			if (!this.alpaca) {
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({ error: "Alpaca API keys not configured" }),
						},
					],
				};
			}

			try {
				const result = await this.alpaca.closeAllPositions();
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(
								{
									...result,
									paper: this.alpaca.isPaper(),
									warning: `ALL POSITIONS CLOSED - ${this.alpaca.isPaper() ? "PAPER TRADING" : "LIVE TRADING"}`,
								},
								null,
								2,
							),
						},
					],
				};
			} catch (e) {
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({
								error: e instanceof Error ? e.message : String(e),
							}),
						},
					],
				};
			}
		});

		// get_trading_config tool
		this.server.tool("get_trading_config", {}, async () => {
			if (!this.alpaca) {
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({
								api_configured: false,
								message: "Alpaca API keys not configured",
							}),
						},
					],
				};
			}

			const config = this.alpaca.getConfig();
			return {
				content: [
					{
						type: "text",
						text: JSON.stringify({ ...config, api_configured: true }, null, 2),
					},
				],
			};
		});
	}

	private determineTrend(data: Record<string, unknown>): string {
		const signals: number[] = [];

		const rsi = data.rsi as { signal?: string } | undefined;
		if (rsi?.signal === "overbought") signals.push(-1);
		else if (rsi?.signal === "oversold") signals.push(1);
		else signals.push(0);

		const macd = data.macd as { trend?: string } | undefined;
		if (macd?.trend === "bullish") signals.push(1);
		else if (macd?.trend === "bearish") signals.push(-1);
		else signals.push(0);

		const avgSignal = signals.length
			? signals.reduce((a, b) => a + b, 0) / signals.length
			: 0;

		if (avgSignal > 0.3) return "bullish";
		if (avgSignal < -0.3) return "bearish";
		return "neutral";
	}

	private assessMarketEnvironment(data: Record<string, unknown>): {
		outlook: string;
		signal_score: number;
		notes: string[];
	} {
		const signals: number[] = [];
		const notes: string[] = [];

		const fedRate = data.fed_funds_rate as number | undefined;
		if (fedRate !== undefined) {
			if (fedRate > 5) {
				signals.push(-1);
				notes.push("High interest rates (restrictive)");
			} else if (fedRate < 2) {
				signals.push(1);
				notes.push("Low interest rates (accommodative)");
			} else {
				signals.push(0);
				notes.push("Moderate interest rates");
			}
		}

		const yieldCurve = data.yield_curve as string | undefined;
		if (yieldCurve === "inverted") {
			signals.push(-1);
			notes.push("Inverted yield curve (recession signal)");
		} else if (yieldCurve === "normal") {
			signals.push(1);
			notes.push("Normal yield curve");
		}

		const unemp = data.unemployment_rate as number | undefined;
		if (unemp !== undefined) {
			if (unemp < 4) {
				signals.push(1);
				notes.push("Low unemployment");
			} else if (unemp > 6) {
				signals.push(-1);
				notes.push("High unemployment");
			}
		}

		const cpiYoy = data.cpi_yoy as number | undefined;
		if (cpiYoy !== undefined) {
			if (cpiYoy > 4) {
				signals.push(-1);
				notes.push(`High inflation (${cpiYoy.toFixed(1)}%)`);
			} else if (cpiYoy < 2) {
				signals.push(0);
				notes.push("Low inflation");
			} else {
				signals.push(1);
				notes.push("Moderate inflation");
			}
		}

		const avgSignal = signals.length
			? signals.reduce((a, b) => a + b, 0) / signals.length
			: 0;

		let outlook = "mixed";
		if (avgSignal > 0.3) outlook = "favorable";
		else if (avgSignal < -0.3) outlook = "challenging";

		return {
			outlook,
			signal_score: Math.round(avgSignal * 100) / 100,
			notes,
		};
	}
}

export default {
	fetch(request: Request, env: Env, ctx: ExecutionContext) {
		const url = new URL(request.url);

		if (url.pathname === "/sse" || url.pathname === "/sse/message") {
			return StockResearchMCP.serveSSE("/sse").fetch(request, env, ctx);
		}

		if (url.pathname === "/mcp") {
			return StockResearchMCP.serve("/mcp").fetch(request, env, ctx);
		}

		return new Response("Stock Research MCP Server. Use /mcp or /sse endpoints.", {
			status: 200,
		});
	},
};
