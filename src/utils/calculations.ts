/**
 * Technical analysis calculations
 */

export interface PriceData {
	high: number;
	low: number;
	close: number;
}

export function calculateSupportResistance(
	prices: PriceData[],
	threshold = 0.02,
): { support: number[]; resistance: number[] } {
	if (!prices.length) {
		return { support: [], resistance: [] };
	}

	const highs = prices.map((p) => p.high);
	const lows = prices.map((p) => p.low);

	const supportCandidates: number[] = [];
	const resistanceCandidates: number[] = [];

	// Find pivot lows (support)
	for (let i = 2; i < lows.length - 2; i++) {
		if (
			lows[i] < lows[i - 1] &&
			lows[i] < lows[i - 2] &&
			lows[i] < lows[i + 1] &&
			lows[i] < lows[i + 2]
		) {
			supportCandidates.push(lows[i]);
		}
	}

	// Find pivot highs (resistance)
	for (let i = 2; i < highs.length - 2; i++) {
		if (
			highs[i] > highs[i - 1] &&
			highs[i] > highs[i - 2] &&
			highs[i] > highs[i + 1] &&
			highs[i] > highs[i + 2]
		) {
			resistanceCandidates.push(highs[i]);
		}
	}

	const support = clusterLevels(supportCandidates, threshold).sort(
		(a, b) => b - a,
	);
	const resistance = clusterLevels(resistanceCandidates, threshold).sort(
		(a, b) => a - b,
	);

	return { support, resistance };
}

function clusterLevels(levels: number[], threshold: number): number[] {
	if (!levels.length) return [];

	const sorted = [...levels].sort((a, b) => a - b);
	const clusters: number[][] = [[sorted[0]]];

	for (const level of sorted.slice(1)) {
		const currentCluster = clusters[clusters.length - 1];
		const clusterAvg =
			currentCluster.reduce((a, b) => a + b, 0) / currentCluster.length;

		if (Math.abs(level - clusterAvg) / clusterAvg <= threshold) {
			currentCluster.push(level);
		} else {
			clusters.push([level]);
		}
	}

	// Return averages sorted by cluster size (significance)
	const result = clusters.map((cluster) => ({
		avg: cluster.reduce((a, b) => a + b, 0) / cluster.length,
		size: cluster.length,
	}));

	result.sort((a, b) => b.size - a.size);
	return result.map((r) => Math.round(r.avg * 100) / 100);
}

export function calculateSMA(prices: number[], period: number): number | null {
	if (prices.length < period) return null;
	const sum = prices.slice(0, period).reduce((a, b) => a + b, 0);
	return Math.round((sum / period) * 100) / 100;
}

export function calculateEMA(prices: number[], period: number): number | null {
	if (prices.length < period) return null;

	// Reverse to get oldest first
	const reversed = [...prices].reverse();
	const multiplier = 2 / (period + 1);

	let ema = reversed.slice(0, period).reduce((a, b) => a + b, 0) / period;

	for (const price of reversed.slice(period)) {
		ema = price * multiplier + ema * (1 - multiplier);
	}

	return Math.round(ema * 100) / 100;
}

export function calculateRSI(
	prices: number[],
	period = 14,
): number | null {
	if (prices.length < period + 1) return null;

	const reversed = [...prices].reverse();
	const gains: number[] = [];
	const losses: number[] = [];

	for (let i = 1; i < reversed.length; i++) {
		const change = reversed[i] - reversed[i - 1];
		gains.push(change > 0 ? change : 0);
		losses.push(change < 0 ? Math.abs(change) : 0);
	}

	if (gains.length < period) return null;

	let avgGain = gains.slice(0, period).reduce((a, b) => a + b, 0) / period;
	let avgLoss = losses.slice(0, period).reduce((a, b) => a + b, 0) / period;

	for (let i = period; i < gains.length; i++) {
		avgGain = (avgGain * (period - 1) + gains[i]) / period;
		avgLoss = (avgLoss * (period - 1) + losses[i]) / period;
	}

	if (avgLoss === 0) return 100;

	const rs = avgGain / avgLoss;
	const rsi = 100 - 100 / (1 + rs);

	return Math.round(rsi * 100) / 100;
}

export function calculateMACD(
	prices: number[],
	fastPeriod = 12,
	slowPeriod = 26,
	signalPeriod = 9,
): { macd: number | null; signal: number | null; histogram: number | null } {
	if (prices.length < slowPeriod + signalPeriod) {
		return { macd: null, signal: null, histogram: null };
	}

	const reversed = [...prices].reverse();

	// Fast EMA
	const fastMult = 2 / (fastPeriod + 1);
	let fastEma =
		reversed.slice(0, fastPeriod).reduce((a, b) => a + b, 0) / fastPeriod;
	const fastEmas = [fastEma];
	for (const price of reversed.slice(fastPeriod)) {
		fastEma = price * fastMult + fastEma * (1 - fastMult);
		fastEmas.push(fastEma);
	}

	// Slow EMA
	const slowMult = 2 / (slowPeriod + 1);
	let slowEma =
		reversed.slice(0, slowPeriod).reduce((a, b) => a + b, 0) / slowPeriod;
	const slowEmas: (number | null)[] = new Array(slowPeriod - fastPeriod).fill(
		null,
	);
	slowEmas.push(slowEma);
	for (const price of reversed.slice(slowPeriod)) {
		slowEma = price * slowMult + slowEma * (1 - slowMult);
		slowEmas.push(slowEma);
	}

	// MACD line
	const macdLine: number[] = [];
	for (let i = 0; i < fastEmas.length; i++) {
		const fast = fastEmas[i];
		const slow = slowEmas[i];
		if (fast !== null && slow !== null) {
			macdLine.push(fast - slow);
		}
	}

	if (macdLine.length < signalPeriod) {
		return { macd: null, signal: null, histogram: null };
	}

	// Signal line
	const signalMult = 2 / (signalPeriod + 1);
	let signal =
		macdLine.slice(0, signalPeriod).reduce((a, b) => a + b, 0) / signalPeriod;
	for (const val of macdLine.slice(signalPeriod)) {
		signal = val * signalMult + signal * (1 - signalMult);
	}

	const macdVal = macdLine[macdLine.length - 1];
	const histogram = macdVal - signal;

	return {
		macd: Math.round(macdVal * 10000) / 10000,
		signal: Math.round(signal * 10000) / 10000,
		histogram: Math.round(histogram * 10000) / 10000,
	};
}

export function calculateBBands(
	prices: number[],
	period = 20,
	stdDev = 2,
): { upper: number | null; middle: number | null; lower: number | null } {
	if (prices.length < period) {
		return { upper: null, middle: null, lower: null };
	}

	const middle = prices.slice(0, period).reduce((a, b) => a + b, 0) / period;
	const variance =
		prices.slice(0, period).reduce((sum, p) => sum + (p - middle) ** 2, 0) /
		period;
	const std = Math.sqrt(variance);

	return {
		upper: Math.round((middle + stdDev * std) * 100) / 100,
		middle: Math.round(middle * 100) / 100,
		lower: Math.round((middle - stdDev * std) * 100) / 100,
	};
}
