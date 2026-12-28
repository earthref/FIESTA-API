/**
 * Updates the API's copy of the MagIC 3.0 data model from the one the MagIC
 * website publishes, and describes what changed.
 *
 *   node scripts/sync_data_model.js                 update the file if needed
 *   node scripts/sync_data_model.js --check         only report, exit 1 if behind
 *   node scripts/sync_data_model.js --summary FILE  also write the report to FILE
 *
 * MAGIC_URL sets the website to read (default https://magic.earthref.org).
 */
const fs = require('fs');
const path = require('path');
const prettier = require('prettier');

const FILE = path.join(__dirname, '../src/v1/configs/magic/data_models/3.0.js');
const START = 'const model = ';
const TIMEOUT_MS = 60 * 1000;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const ruleName = (rule) => rule.replace(/\(.*/, '');

const columnsOf = (model) => {
	const columns = {};
	Object.keys(model.tables).forEach((table) =>
		Object.keys(model.tables[table].columns).forEach((column) => {
			columns[`${table}.${column}`] = model.tables[table].columns[column];
		})
	);
	return columns;
};

// Throws unless the download is a usable 3.0 data model.
const check = (model) => {
	if (!isObject(model) || model.data_model_version !== '3.0')
		throw new Error('The download is not a 3.0 data model.');
	if (!isObject(model.tables) || !Object.keys(model.tables).length)
		throw new Error('The downloaded data model has no tables.');
	Object.keys(model.tables).forEach((table) => {
		const { columns } = model.tables[table];
		if (!isObject(columns) || !Object.keys(columns).length)
			throw new Error(`The downloaded table "${table}" has no columns.`);
		Object.keys(columns).forEach((column) => {
			const { type, position, validations } = columns[column] || {};
			if (typeof type !== 'string' || typeof position !== 'number')
				throw new Error(`"${table}.${column}" has no type or position.`);
			if (
				validations !== undefined &&
				!(
					Array.isArray(validations) &&
					validations.every((x) => typeof x === 'string')
				)
			)
				throw new Error(`"${table}.${column}" has malformed validations.`);
		});
	});
};

// Lists what changed, with what a reviewer should look at first.
const summarize = (before, after, source) => {
	const a = columnsOf(before);
	const b = columnsOf(after);
	const added = Object.keys(b).filter((c) => !a[c]);
	const removed = Object.keys(a).filter((c) => !b[c]);
	const shared = Object.keys(b).filter((c) => a[c]);
	const changed = (field) =>
		shared.filter((c) => !same(a[c][field], b[c][field]));
	const code = (x) =>
		x === undefined ? 'none' : `\`${JSON.stringify(x).replace(/`/g, "'")}\``;

	const known = (columns, pick) =>
		new Set([].concat(...Object.keys(columns).map((c) => pick(columns[c]))));
	const rules = (column) => (column.validations || []).map(ruleName);
	const types = (column) => [column.type];
	const unknown = (pick) =>
		[...known(b, pick)].filter((x) => !known(a, pick).has(x));

	const lines = [
		`Updates the API's 3.0 data model from ${before.updated_day} to ${after.updated_day}, copied from ${source}.`,
	];
	const section = (title, items) => {
		if (items.length)
			lines.push('', `### ${title}`, '', ...items.map((x) => `- ${x}`));
	};
	section('Check before merging', [
		...unknown(rules).map(
			(x) =>
				`The rule \`${x}()\` is new. Unless \`validate_contribution.js\` handles it, the API will ignore it.`
		),
		...unknown(types).map(
			(x) =>
				`The column type \`${x}\` is new. Validation, summaries and exports may need code for it.`
		),
		...removed.map(
			(c) =>
				`\`${c}\` was removed. The API's text downloads will leave out any data in it.`
		),
	]);
	section(
		'New columns',
		added.map((c) => `\`${c}\` (${b[c].type}): ${b[c].label}`)
	);
	section(
		'Changed validation rules',
		changed('validations').map(
			(c) => `\`${c}\`: ${code(a[c].validations)} → ${code(b[c].validations)}`
		)
	);
	section(
		'Changed types and units',
		['type', 'unit'].reduce(
			(items, field) =>
				items.concat(
					changed(field).map(
						(c) =>
							`\`${c}\` ${field}: ${code(a[c][field])} → ${code(b[c][field])}`
					)
				),
			[]
		)
	);
	if (lines.length === 1)
		lines.push(
			'',
			'No columns, rules, types or units changed, only text, order or other details.'
		);
	return `${lines.join('\n')}\n`;
};

// Puts objects on several lines and arrays of small objects on one, which is how
// the file is laid out, so that a pull request shows only real changes.
const toSource = (x, inArray) => {
	if (Array.isArray(x)) return `[${x.map((y) => toSource(y, true)).join(',')}]`;
	if (!isObject(x)) return JSON.stringify(x);
	const properties = Object.keys(x).map(
		(k) => `${JSON.stringify(k)}:${toSource(x[k], false)}`
	);
	return `{${inArray ? '' : '\n'}${properties.join(',')}}`;
};

const main = async () => {
	const args = process.argv.slice(2);
	const summaryFile = args.includes('--summary')
		? args[args.indexOf('--summary') + 1]
		: undefined;
	const baseUrl = (
		process.env.MAGIC_URL || 'https://magic.earthref.org'
	).replace(/\/+$/, '');
	const url = `${baseUrl}/MagIC/data-models/3.0.json`;

	const response = await fetch(url, {
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (!response.ok) throw new Error(`${url} returned ${response.status}.`);
	const after = await response.json();
	check(after);

	const { model: before } = require(FILE);
	if (same(before, after)) {
		console.log(`The data model is up to date (${before.updated_day}).`);
		return;
	}

	const summary = summarize(before, after, url);
	console.log(summary);
	if (summaryFile) fs.writeFileSync(summaryFile, summary);
	if (args.includes('--check')) {
		process.exitCode = 1;
		return;
	}

	const current = fs.readFileSync(FILE, 'utf8');
	const start = current.indexOf(START);
	if (start === -1) throw new Error(`"${START}" was not found in ${FILE}.`);
	const source = `${current.slice(0, start)}${START}${toSource(after, false)};\n\nmodule.exports = { model };\n`;
	const options = await prettier.resolveConfig(FILE);
	const formatted = await prettier.format(source, {
		...options,
		filepath: FILE,
	});
	fs.writeFileSync(FILE, formatted);
	delete require.cache[FILE];
	if (!same(require(FILE).model, after))
		throw new Error('The written data model does not match the download.');
};

main().catch((e) => {
	console.error(e.message);
	process.exitCode = 2;
});
