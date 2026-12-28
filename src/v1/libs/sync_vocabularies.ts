import { cvs } from '../configs/controlled_vocabularies.js';
import { methodCodes } from '../configs/magic/method_codes.js';

/**
 * Keeps the controlled vocabularies and method codes in step with the MagIC
 * website, which is the source of truth for both. The copies in ../configs are
 * only the fallback used until the first successful download.
 *
 * The lists are updated in place, so code that has already imported `cvs` or
 * `methodCodes` sees the new contents.
 */

type Lists = Record<string, any>;

interface Source {
	name: string;
	path: string;
	target: Lists;
	// The property that holds a group's entries, and the text field of an entry.
	entries: string;
	key: string;
}

const sources: Source[] = [
	{
		name: 'controlled vocabularies',
		path: '/MagIC/vocabularies/controlled.json',
		target: cvs,
		entries: 'items',
		key: 'item',
	},
	{
		name: 'method codes',
		path: '/MagIC/method-codes.json',
		target: methodCodes,
		entries: 'codes',
		key: 'code',
	},
];

const TIMEOUT_MS = 10 * 1000;
const RETRY_MS = 5 * 60 * 1000;
// A download that loses more than this share of the entries is not trusted.
const MAX_LOSS = 0.1;

const count = (lists: Lists, entries: string): number =>
	Object.keys(lists).reduce((n, k) => n + lists[k][entries].length, 0);

// Throws unless the download is complete enough to replace the current lists.
const check = (fresh: any, { target, entries, key }: Source): void => {
	if (!fresh || typeof fresh !== 'object' || Array.isArray(fresh))
		throw new Error('the response is not a JSON object');
	Object.keys(target).forEach((group) => {
		if (!fresh[group]) throw new Error(`"${group}" is missing`);
	});
	Object.keys(fresh).forEach((group) => {
		const list = fresh[group] && fresh[group][entries];
		if (!Array.isArray(list) || list.length === 0)
			throw new Error(`"${group}" has no ${entries}`);
		if (!list.every((x) => x && typeof x[key] === 'string' && x[key] !== ''))
			throw new Error(`"${group}" has an entry without a valid "${key}"`);
	});
	const before = count(target, entries);
	const after = count(fresh, entries);
	if (after < before * (1 - MAX_LOSS))
		throw new Error(`it has only ${after} entries, down from ${before}`);
};

const syncSource = async (source: Source, baseUrl: string): Promise<void> => {
	const response = await fetch(`${baseUrl}${source.path}`, {
		headers: { Accept: 'application/json, text/plain' },
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (!response.ok) throw new Error(`HTTP status ${response.status}`);
	const fresh: any = await response.json();
	check(fresh, source);
	Object.assign(source.target, fresh);
};

/**
 * Downloads every list once. A list that fails keeps its current contents.
 * Never rejects; returns whether every list was updated.
 */
export const syncVocabularies = async (baseUrl: string): Promise<boolean> => {
	const url = baseUrl.replace(/\/+$/, '');
	const results = await Promise.all(
		sources.map(async (source) => {
			try {
				await syncSource(source, url);
				return true;
			} catch (e) {
				console.error(
					`Keeping the current ${source.name}; ${url}${source.path} failed:`,
					e.message
				);
				return false;
			}
		})
	);
	return results.every((ok) => ok);
};

/**
 * Syncs now and then every VOCABULARY_SYNC_MINUTES (default 60, 0 turns it
 * off), retrying sooner after a failure. Returns a function that stops it.
 */
export const startVocabularySync = (): (() => void) => {
	const baseUrl = process.env.MAGIC_URL || 'https://magic.earthref.org';
	const setting = process.env.VOCABULARY_SYNC_MINUTES;
	const parsed = setting ? Number(setting) : 60;
	// Capped at a day, well inside the longest delay a timer accepts.
	const minutes = parsed >= 0 ? Math.min(parsed, 24 * 60) : 60;
	if (minutes === 0) return () => undefined;

	const interval = Math.max(minutes, 1) * 60 * 1000;
	let timer: NodeJS.Timeout;
	let stopped = false;
	const run = async () => {
		const ok = await syncVocabularies(baseUrl);
		if (stopped) return;
		timer = setTimeout(run, ok ? interval : Math.min(interval, RETRY_MS));
		timer.unref();
	};
	run();
	return () => {
		stopped = true;
		clearTimeout(timer);
	};
};
