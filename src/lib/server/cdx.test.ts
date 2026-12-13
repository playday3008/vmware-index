import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { archiveFetch, resolveTimestamp, resolveTimestamps } from './cdx';
import { clear } from './cache';

const WS_WINDOWS_URL = 'https://softwareupdate.vmware.com/cds/vmw-desktop/ws-windows.xml';
const GZ_URL = 'https://softwareupdate.vmware.com/cds/vmw-desktop/ws/17.0.0/metadata.xml.gz';

function row(timestamp: string) {
	return [
		'com,vmware,softwareupdate)/cds/vmw-desktop/ws-windows.xml',
		timestamp,
		WS_WINDOWS_URL,
		'application/xml',
		'200',
		'DIGEST',
		'897'
	];
}

const HEADER = ['urlkey', 'timestamp', 'original', 'mimetype', 'statuscode', 'digest', 'length'];

function mockCdx(rows: string[][]) {
	vi.stubGlobal(
		'fetch',
		vi.fn().mockResolvedValue({
			ok: true,
			json: () => Promise.resolve([HEADER, ...rows])
		})
	);
}

describe('resolveTimestamps', () => {
	beforeEach(() => {
		clear();
		mockCdx([row('20240913183755'), row('20241003182329'), row('20250221215224')]);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('returns CDX timestamps newest first', async () => {
		const ts = await resolveTimestamps(WS_WINDOWS_URL, 'product-xml');
		expect(ts).toEqual(['20250221215224', '20241003182329', '20240913183755']);
	});

	it('keeps only the newest `limit` timestamps', async () => {
		const ts = await resolveTimestamps(WS_WINDOWS_URL, 'product-xml', 2);
		expect(ts).toEqual(['20250221215224', '20241003182329']);
	});

	it('requests digest collapse from CDX', async () => {
		await resolveTimestamps(WS_WINDOWS_URL, 'product-xml');
		const url = new URL(vi.mocked(fetch).mock.calls[0][0] as string);
		expect(url.searchParams.get('collapse')).toBe('digest');
	});

	it('appends the known-good fallback after CDX timestamps', async () => {
		mockCdx([row('20251224035924'), row('20261209143418')]);
		const ts = await resolveTimestamps(WS_WINDOWS_URL, 'product-xml');
		expect(ts).toEqual(['20261209143418', '20251224035924', '20250221215224']);
	});

	it('does not repeat the fallback when CDX already returned it', async () => {
		const ts = await resolveTimestamps(WS_WINDOWS_URL, 'product-xml');
		expect(ts.filter((t) => t === '20250221215224')).toHaveLength(1);
	});

	it('does not append a fallback to metadata-gz CDX timestamps', async () => {
		mockCdx([row('20241003182329')]);
		expect(await resolveTimestamps(GZ_URL, 'metadata-gz')).toEqual(['20241003182329']);
	});

	it('caches the timestamps on subsequent calls', async () => {
		await resolveTimestamps(WS_WINDOWS_URL, 'product-xml');
		await resolveTimestamps(WS_WINDOWS_URL, 'product-xml');
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it('returns the per-product fallback when the CDX API fails', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network error')));
		expect(await resolveTimestamps(WS_WINDOWS_URL, 'product-xml')).toEqual(['20250221215224']);
		expect(
			await resolveTimestamps(
				'https://softwareupdate.vmware.com/cds/vmw-desktop/player-linux.xml',
				'product-xml'
			)
		).toEqual(['20250313181114']);
	});

	it('returns the default product fallback for an unknown XML file', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network error')));
		const ts = await resolveTimestamps(
			'https://softwareupdate.vmware.com/cds/vmw-desktop/unknown.xml',
			'product-xml'
		);
		expect(ts).toEqual(['20250221215224']);
	});

	it('returns the fallback when CDX returns no rows', async () => {
		mockCdx([]);
		const ts = await resolveTimestamps(WS_WINDOWS_URL, 'product-xml');
		expect(ts).toEqual(['20250221215224']);
	});

	it('returns the metadata-gz fallback for that category', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('timeout')));
		expect(await resolveTimestamps(GZ_URL, 'metadata-gz')).toEqual(['20240910091207']);
	});
});

describe('resolveTimestamp', () => {
	beforeEach(() => {
		clear();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('returns the newest timestamp', async () => {
		mockCdx([row('20241003182329'), row('20250221215224')]);
		expect(await resolveTimestamp(WS_WINDOWS_URL, 'product-xml')).toBe('20250221215224');
	});

	it('returns the fallback when the CDX API fails', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network error')));
		expect(await resolveTimestamp(GZ_URL, 'metadata-gz')).toBe('20240910091207');
	});
});

describe('archiveFetch', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('identifies itself and caches only successful responses', async () => {
		const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
		vi.stubGlobal('fetch', fetchMock);

		await archiveFetch('https://web.archive.org/x', 1000, 60);

		const init = fetchMock.mock.calls[0][1];
		expect(init.headers['User-Agent']).toMatch(/vmware-index/);
		expect(init.cf).toEqual({ cacheEverything: true, cacheTtlByStatus: { '200-299': 60 } });
	});

	it('retries once after a 429', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce({
				ok: false,
				status: 429,
				headers: new Headers({ 'Retry-After': '0' })
			})
			.mockResolvedValueOnce({ ok: true, status: 200 });
		vi.stubGlobal('fetch', fetchMock);

		const response = await archiveFetch('https://web.archive.org/x', 1000, 60);

		expect(response.status).toBe(200);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
});
