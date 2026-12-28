import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import {
	jest,
	describe,
	beforeAll,
	beforeEach,
	afterAll,
	test,
	expect,
} from '@jest/globals';

import { cvs } from '../configs/controlled_vocabularies.js';
import { methodCodes } from '../configs/magic/method_codes.js';
import { syncVocabularies } from './sync_vocabularies';
import { Validator } from './validate_contribution.js';
import { Parser } from './parse_contribution.js';

const CVS = '/MagIC/vocabularies/controlled.json';
const CODES = '/MagIC/method-codes.json';
const NEW_LAB = 'Test Laboratory (University of Nowhere, Atlantis)';
const NEW_CODE = 'LP-TEST-ONLY';
const copy = (x) => JSON.parse(JSON.stringify(x));
const originals = { cvs: copy(cvs), codes: copy(methodCodes) };

const messages = async (lab: string, code: string): Promise<string> => {
	const parser = new Parser({} as any);
	await parser.parsePromise({
		text:
			'tab delimited\tcontribution\nid\tlab_names\n' +
			`1\t${lab}\n>>>>>>>>>>\n` +
			'tab delimited\tlocations\nlocation\tmethod_codes\n' +
			`A\t${code}\n`,
	} as any);
	const validator = new Validator({} as any);
	await validator.validatePromise((parser as any).json);
	return JSON.stringify((validator as any).validation);
};

describe('Vocabulary sync', () => {
	let server: Server;
	let url: string;
	let routes: Record<string, { status?: number; body: string }>;

	beforeAll(async () => {
		jest.spyOn(console, 'error').mockImplementation(() => undefined);
		server = createServer((req, res) => {
			const route = routes[req.url];
			res.statusCode = route ? route.status || 200 : 404;
			res.setHeader('Content-Type', 'text/plain;charset=utf-8');
			res.end(route ? route.body : 'Not found');
		});
		await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
		url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	});

	afterAll(() => {
		server.close();
	});

	beforeEach(() => {
		Object.assign(cvs, copy(originals.cvs));
		Object.assign(methodCodes, copy(originals.codes));
		routes = {
			[CVS]: { body: JSON.stringify(originals.cvs) },
			[CODES]: { body: JSON.stringify(originals.codes) },
		};
	});

	test('the validator accepts a lab and method code after a sync', async () => {
		const before = await messages(NEW_LAB, NEW_CODE);
		expect(before).toContain(NEW_LAB);
		expect(before).toContain(NEW_CODE);

		const freshCvs = copy(originals.cvs);
		freshCvs.lab_names.items.push({ item: NEW_LAB });
		const freshCodes = copy(originals.codes);
		freshCodes[Object.keys(freshCodes)[0]].codes.push({ code: NEW_CODE });
		routes[CVS].body = JSON.stringify(freshCvs);
		routes[CODES].body = JSON.stringify(freshCodes);
		expect(await syncVocabularies(`${url}/`)).toBe(true);

		const after = await messages(NEW_LAB, NEW_CODE);
		expect(after).not.toContain(NEW_LAB);
		expect(after).not.toContain(NEW_CODE);
	});

	test('a removed entry is rejected after a sync', async () => {
		const fresh = copy(originals.cvs);
		const lab = fresh.lab_names.items.shift().item;
		routes[CVS].body = JSON.stringify(fresh);
		expect(await syncVocabularies(url)).toBe(true);
		expect(await messages(lab, NEW_CODE)).toContain(lab);
	});

	const missing = copy(originals.cvs);
	delete missing.lab_names;
	const empty = copy(originals.cvs);
	empty.lab_names.items = [];
	const malformed = copy(originals.cvs);
	malformed.lab_names.items.push({ label: 'No item' });
	const shrunk = copy(originals.cvs);
	Object.keys(shrunk).forEach((k) => {
		shrunk[k].items = shrunk[k].items.slice(0, 1);
	});
	const good = JSON.stringify(originals.cvs);

	test.each([
		['an HTTP error', { status: 503, body: good }],
		['an HTML page', { body: '<!DOCTYPE html><html></html>' }],
		['cut-off JSON', { body: good.slice(0, good.length / 2) }],
		['null', { body: 'null' }],
		['a missing vocabulary', { body: JSON.stringify(missing) }],
		['an empty vocabulary', { body: JSON.stringify(empty) }],
		['a malformed entry', { body: JSON.stringify(malformed) }],
		['far fewer entries', { body: JSON.stringify(shrunk) }],
	])('%s leaves the vocabularies unchanged', async (_name, route) => {
		routes[CVS] = route;
		expect(await syncVocabularies(url)).toBe(false);
		expect(cvs).toEqual(originals.cvs);
	});

	test('an unreachable server leaves everything unchanged', async () => {
		expect(await syncVocabularies('http://127.0.0.1:1')).toBe(false);
		expect(cvs).toEqual(originals.cvs);
		expect(methodCodes).toEqual(originals.codes);
	});

	test('one list still updates when the other fails', async () => {
		const fresh = copy(originals.cvs);
		fresh.lab_names.items.push({ item: NEW_LAB });
		routes[CVS].body = JSON.stringify(fresh);
		delete routes[CODES];
		expect(await syncVocabularies(url)).toBe(false);
		expect(cvs).toEqual(fresh);
		expect(methodCodes).toEqual(originals.codes);
	});
});
