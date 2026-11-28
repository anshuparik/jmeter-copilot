import * as fs from 'fs';
import * as vscode from 'vscode';
import { XMLParser } from 'fast-xml-parser';
import { SampleResult, AssertionResult } from '../model/types';

function decodeEntities(value: string): string {
  if (!value) return value;
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9A-Fa-f]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

function toString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'object') {
    if ('_text' in value) {
      const rawText = (value as { _text?: unknown })._text;
      if (rawText === undefined || rawText === null) return undefined;
      const decoded = decodeEntities(String(rawText));
      return decoded.trim().length > 0 ? decoded : undefined;
    }
    return undefined;
  }
  if (typeof value === 'string') {
    const decoded = decodeEntities(value);
    return decoded.trim().length > 0 ? decoded : undefined;
  }
  return String(value);
}

function unwrapText(value: unknown): unknown {
  if (typeof value === 'object' && value !== null && '_text' in value) {
    return (value as { _text?: unknown })._text;
  }
  return value;
}

function toNumber(value: unknown): number | undefined {
  const unwrapped = unwrapText(value);
  if (unwrapped === undefined || unwrapped === null || unwrapped === '') return undefined;
  const parsed = Number(unwrapped);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function toBoolean(value: unknown): boolean | undefined {
  const unwrapped = unwrapText(value);
  if (typeof unwrapped === 'boolean') return unwrapped;
  if (typeof unwrapped === 'string') return unwrapped.toLowerCase() === 'true';
  return undefined;
}

function mapAssertion(node: any): AssertionResult {
  return {
    name: toString(node?.name),
    failure: toBoolean(node?.failure),
    failureMessage: toString(node?.failureMessage),
    success: toBoolean(node?.success)
  };
}

function mapSample(node: any, maxBytes: number = 100000): SampleResult {
  const rawAssertions = node?.assertionResult;
  const assertionResults: AssertionResult[] = Array.isArray(rawAssertions)
    ? rawAssertions.map(mapAssertion)
    : rawAssertions
      ? [mapAssertion(rawAssertions)]
      : [];

  const rawHttp = node?.httpSample;
  const rawSample = node?.sample;

  const childHttp: any[] = Array.isArray(rawHttp) ? rawHttp : rawHttp ? [rawHttp] : [];
  const childSample: any[] = Array.isArray(rawSample) ? rawSample : rawSample ? [rawSample] : [];
  const allChildren = [...childHttp, ...childSample];

  const subResults: SampleResult[] = allChildren.map((c) => mapSample(c, maxBytes));

  let rawResponseBody = toString(node?.responseData);
  let bodyTruncated = false;
  if (rawResponseBody && rawResponseBody.length > maxBytes) {
    rawResponseBody = rawResponseBody.slice(0, maxBytes);
    bodyTruncated = true;
  }

  return {
    label: toString(node?.lb),
    responseCode: toString(node?.rc),
    responseMessage: toString(node?.rm),
    success: toBoolean(node?.s),
    elapsed: toNumber(node?.t),
    latency: toNumber(node?.lt),
    timestamp: toNumber(node?.ts),
    thread: toString(node?.tn),
    url: toString(node?.['java.net.URL']) || toString(node?.url),
    method: toString(node?.method),
    queryString: toString(node?.queryString),
    cookies: toString(node?.cookies),
    requestHeader: toString(node?.requestHeader),
    samplerData: toString(node?.samplerData),
    responseHeader: toString(node?.responseHeader),
    responseData: rawResponseBody,
    requestData: toString(node?.requestData),
    bodyTruncated,
    assertions: assertionResults,
    subResults
  };
}

const XML_PARSER_OPTIONS = {
  ignoreAttributes: false,
  attributeNamePrefix: '',
  preserveOrder: false,
  processEntities: false,
  textNodeName: '_text',
  isArray: (name: string) => name === 'sample' || name === 'httpSample' || name === 'assertionResult'
};

const MAX_RETAINED_BODY_BYTES = 20 * 1024 * 1024;
const MAX_RETAINED_FAILURE_BYTES = 15 * 1024 * 1024;
const STREAM_CHUNK_SIZE = 512 * 1024;

interface SampleSourceRange {
  offset: number;
  length: number;
  format: 'xml' | 'csv';
  csvHeaders?: string[];
}

export interface IncrementalCountState {
  offset: number;
  isCsv?: boolean;
  csvHeaders?: string[];
  successCol?: number;
  depth: number;
  inCdata: boolean;
  carry: Buffer;
  total: number;
  passed: number;
  failed: number;
}

const sampleSourceRanges = new WeakMap<SampleResult, SampleSourceRange>();

function measureSampleHeavyBytes(sample: SampleResult): number {
  let total =
    (sample.responseData?.length ?? 0) +
    (sample.responseHeader?.length ?? 0) +
    (sample.requestHeader?.length ?? 0) +
    (sample.requestData?.length ?? 0) +
    (sample.samplerData?.length ?? 0) +
    (sample.cookies?.length ?? 0) +
    (sample.queryString?.length ?? 0);
  if (sample.subResults) {
    for (const sub of sample.subResults) {
      total += measureSampleHeavyBytes(sub);
    }
  }
  return total;
}

function stripSampleHeavyFields(sample: SampleResult): void {
  sample.responseData = undefined;
  sample.responseHeader = undefined;
  sample.requestHeader = undefined;
  sample.requestData = undefined;
  sample.samplerData = undefined;
  sample.cookies = undefined;
  sample.queryString = undefined;
  if (sample.subResults) {
    for (const sub of sample.subResults) {
      stripSampleHeavyFields(sub);
    }
  }
}

function isTagWhitespace(byte: number): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

function isTagDelimiter(byte: number): boolean {
  return isTagWhitespace(byte) || byte === 0x3e || byte === 0x2f;
}

function matchesAsciiAt(buf: Buffer, offset: number, ascii: string): boolean {
  if (offset + ascii.length > buf.length) return false;
  for (let i = 0; i < ascii.length; i++) {
    if (buf[offset + i] !== ascii.charCodeAt(i)) return false;
  }
  return true;
}

function matchSampleOpenTag(buf: Buffer, lt: number): boolean {
  if (matchesAsciiAt(buf, lt, '<httpSample') && lt + 11 < buf.length && isTagDelimiter(buf[lt + 11])) {
    return true;
  }
  if (matchesAsciiAt(buf, lt, '<sample') && lt + 7 < buf.length && isTagDelimiter(buf[lt + 7])) {
    return true;
  }
  return false;
}

function matchSampleCloseTagEnd(buf: Buffer, lt: number): number {
  let pos = -1;
  if (matchesAsciiAt(buf, lt, '</httpSample')) {
    pos = lt + 12;
  } else if (matchesAsciiAt(buf, lt, '</sample')) {
    pos = lt + 8;
  } else {
    return -1;
  }
  while (pos < buf.length && isTagWhitespace(buf[pos])) {
    pos++;
  }
  if (pos < buf.length && buf[pos] === 0x3e) {
    return pos + 1;
  }
  return -1;
}

function findTagEnd(buf: Buffer, startAfterLt: number): number {
  let quote = 0;
  for (let i = startAfterLt; i < buf.length; i++) {
    const b = buf[i];
    if (quote !== 0) {
      if (b === quote) quote = 0;
    } else if (b === 0x22 || b === 0x27) {
      quote = b;
    } else if (b === 0x3e) {
      return i;
    }
  }
  return -1;
}

function isSelfClosingTag(buf: Buffer, lt: number, gt: number): boolean {
  let prev = gt - 1;
  while (prev > lt && isTagWhitespace(buf[prev])) {
    prev--;
  }
  return prev > lt && buf[prev] === 0x2f;
}

function scanXmlSampleBlocks(
  buf: Buffer,
  isEof: boolean,
  globalOffset: number,
  onBlock: (slice: Buffer, fileOffset: number, length: number) => void
): number {
  let pos = 0;
  const len = buf.length;

  while (pos < len) {
    const lt = buf.indexOf(0x3c, pos);
    if (lt === -1) {
      return len;
    }

    if (matchesAsciiAt(buf, lt, '<!--')) {
      const commentEnd = buf.indexOf('-->', lt + 4);
      if (commentEnd === -1) {
        return isEof ? len : lt;
      }
      pos = commentEnd + 3;
      continue;
    }

    if (!isEof && len - lt < 13) {
      return lt;
    }

    if (!matchSampleOpenTag(buf, lt)) {
      pos = lt + 1;
      continue;
    }

    const sampleStart = lt;
    let depth = 0;
    let cur = lt;
    let inCdata = false;
    let completed = false;

    while (cur < len) {
      if (inCdata) {
        const cdataEnd = buf.indexOf(']]>', cur);
        if (cdataEnd === -1) {
          return isEof ? len : sampleStart;
        }
        inCdata = false;
        cur = cdataEnd + 3;
        continue;
      }

      const nextLt = buf.indexOf(0x3c, cur);
      if (nextLt === -1) {
        return isEof ? len : sampleStart;
      }

      if (!isEof && len - nextLt < 14) {
        return sampleStart;
      }

      if (matchesAsciiAt(buf, nextLt, '<!--')) {
        const commentEnd = buf.indexOf('-->', nextLt + 4);
        if (commentEnd === -1) {
          return isEof ? len : sampleStart;
        }
        cur = commentEnd + 3;
        continue;
      }

      if (matchesAsciiAt(buf, nextLt, '<![CDATA[')) {
        inCdata = true;
        cur = nextLt + 9;
        continue;
      }

      const closeEnd = matchSampleCloseTagEnd(buf, nextLt);
      if (closeEnd !== -1) {
        depth--;
        cur = closeEnd;
        if (depth <= 0) {
          onBlock(buf.subarray(sampleStart, cur), globalOffset + sampleStart, cur - sampleStart);
          pos = cur;
          completed = true;
          break;
        }
        continue;
      }

      const tagEnd = findTagEnd(buf, nextLt + 1);
      if (tagEnd === -1) {
        return isEof ? len : sampleStart;
      }

      if (matchSampleOpenTag(buf, nextLt)) {
        const selfClosing = isSelfClosingTag(buf, nextLt, tagEnd);
        if (selfClosing) {
          if (depth === 0) {
            const end = tagEnd + 1;
            onBlock(buf.subarray(sampleStart, end), globalOffset + sampleStart, end - sampleStart);
            pos = end;
            completed = true;
            break;
          }
        } else {
          depth++;
        }
      }

      cur = tagEnd + 1;
    }

    if (!completed) {
      return isEof ? len : sampleStart;
    }
  }

  return len;
}

export class JtlParser {
  public static createIncrementalState(): IncrementalCountState {
    return {
      offset: 0,
      depth: 0,
      inCdata: false,
      carry: Buffer.alloc(0),
      total: 0,
      passed: 0,
      failed: 0
    };
  }

  public static async countSamplesIncremental(filePath: string, state: IncrementalCountState): Promise<IncrementalCountState> {
    if (!fs.existsSync(filePath)) {
      return state;
    }
    const stats = await fs.promises.stat(filePath);
    if (stats.size <= state.offset) {
      return state;
    }

    const handle = await fs.promises.open(filePath, 'r');
    try {
      let readPos = state.offset;
      const buf = Buffer.allocUnsafe(STREAM_CHUNK_SIZE);
      let combined = state.carry;

      while (readPos < stats.size) {
        const toRead = Math.min(STREAM_CHUNK_SIZE, stats.size - readPos);
        const { bytesRead } = await handle.read(buf, 0, toRead, readPos);
        if (bytesRead <= 0) break;
        readPos += bytesRead;

        const chunk = buf.subarray(0, bytesRead);
        combined = combined.length > 0 ? Buffer.concat([combined, chunk]) : Buffer.from(chunk);

        if (state.isCsv === undefined) {
          const nlIdx = combined.indexOf(0x0a);
          if (nlIdx === -1 && readPos < stats.size) {
            continue;
          }
          const firstLine = combined.subarray(0, nlIdx >= 0 ? nlIdx : combined.length).toString('utf8');
          state.isCsv = this.isCsv(firstLine);
          if (state.isCsv) {
            state.csvHeaders = this.parseCsvLine(firstLine.trimEnd()).map((h) => h.trim());
            state.successCol = state.csvHeaders.indexOf('success');
            combined = nlIdx >= 0 ? Buffer.from(combined.subarray(nlIdx + 1)) : Buffer.alloc(0);
          }
        }

        if (state.isCsv) {
          const consumed = this.consumeCsvLinesFromBuffer(combined, false, (line) => {
            if (!line.trim()) return;
            state.total++;
            if (state.successCol !== undefined && state.successCol >= 0) {
              const fields = this.parseCsvLine(line);
              const val = fields[state.successCol];
              if (val && val.trim().toLowerCase() === 'false') {
                state.failed++;
              } else {
                state.passed++;
              }
            } else {
              state.passed++;
            }
          });
          combined = consumed < combined.length ? Buffer.from(combined.subarray(consumed)) : Buffer.alloc(0);
        } else {
          const consumed = this.scanXmlCountsIncremental(combined, state);
          combined = consumed < combined.length ? Buffer.from(combined.subarray(consumed)) : Buffer.alloc(0);
        }
      }

      state.carry = combined;
      state.offset = readPos;
      return state;
    } finally {
      await handle.close();
    }
  }

  private static scanXmlCountsIncremental(buf: Buffer, state: IncrementalCountState): number {
    let pos = 0;
    const len = buf.length;

    while (pos < len) {
      if (state.inCdata) {
        const cdEnd = buf.indexOf(']]>', pos);
        if (cdEnd === -1) {
          return Math.max(0, len - 2);
        }
        state.inCdata = false;
        pos = cdEnd + 3;
        continue;
      }

      const lt = buf.indexOf(0x3c, pos);
      if (lt === -1) {
        return len;
      }

      if (len - lt < 14) {
        return lt;
      }

      if (matchesAsciiAt(buf, lt, '<!--')) {
        const cEnd = buf.indexOf('-->', lt + 4);
        if (cEnd === -1) return lt;
        pos = cEnd + 3;
        continue;
      }

      if (matchesAsciiAt(buf, lt, '<![CDATA[')) {
        state.inCdata = true;
        pos = lt + 9;
        continue;
      }

      const closeEnd = matchSampleCloseTagEnd(buf, lt);
      if (closeEnd !== -1) {
        if (state.depth > 0) state.depth--;
        pos = closeEnd;
        continue;
      }

      const tagEnd = findTagEnd(buf, lt + 1);
      if (tagEnd === -1) {
        return lt;
      }

      if (matchSampleOpenTag(buf, lt)) {
        const selfClosing = isSelfClosingTag(buf, lt, tagEnd);
        if (state.depth === 0) {
          const openTag = buf.subarray(lt, tagEnd + 1).toString('utf8');
          state.total++;
          if (/\bs=["']false["']/i.test(openTag)) {
            state.failed++;
          } else {
            state.passed++;
          }
        }
        if (!selfClosing) {
          state.depth++;
        }
      }

      pos = tagEnd + 1;
    }

    return len;
  }

  private static consumeCsvLinesFromBuffer(buf: Buffer, isEof: boolean, onLine: (line: string) => void): number {
    let lineStart = 0;
    let inQuotes = false;
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i];
      if (b === 0x22) {
        inQuotes = !inQuotes;
      } else if (b === 0x0a && !inQuotes) {
        let end = i;
        if (end > lineStart && buf[end - 1] === 0x0d) end--;
        onLine(buf.subarray(lineStart, end).toString('utf8'));
        lineStart = i + 1;
      }
    }
    if (isEof && lineStart < buf.length) {
      let end = buf.length;
      if (end > lineStart && buf[end - 1] === 0x0d) end--;
      onLine(buf.subarray(lineStart, end).toString('utf8'));
      return buf.length;
    }
    return lineStart;
  }

  public static async hydrateSample(jtlPath: string | undefined, sample: SampleResult, maxResponseBytes?: number): Promise<SampleResult> {
    if (!jtlPath || !fs.existsSync(jtlPath)) {
      return sample;
    }
    const range = sampleSourceRanges.get(sample);
    if (!range) {
      return sample;
    }

    const maxBytes = maxResponseBytes ?? vscode.workspace.getConfiguration('jmeter').get<number>('maxResponseBytes', 100000);
    const handle = await fs.promises.open(jtlPath, 'r');
    try {
      const buf = Buffer.allocUnsafe(range.length);
      const { bytesRead } = await handle.read(buf, 0, range.length, range.offset);
      const text = buf.subarray(0, bytesRead).toString('utf8');

      if (range.format === 'csv' && range.csvHeaders) {
        return this.mapCsvFields(range.csvHeaders, this.parseCsvLine(text), maxBytes);
      }

      const parser = new XMLParser(XML_PARSER_OPTIONS);
      const parsed = parser.parse(text);
      const rawNode = Array.isArray(parsed?.httpSample)
        ? parsed.httpSample[0]
        : Array.isArray(parsed?.sample)
          ? parsed.sample[0]
          : parsed?.httpSample ?? parsed?.sample;
      return rawNode ? mapSample(rawNode, maxBytes) : sample;
    } catch {
      return sample;
    } finally {
      await handle.close();
    }
  }

  public static parseString(content: string, maxResponseBytes?: number): SampleResult[] {
    const trimmed = content.trim();
    if (!trimmed) {
      return [];
    }

    if (this.isCsv(trimmed)) {
      return this.parseCsv(trimmed, maxResponseBytes);
    }

    const maxBytes = maxResponseBytes ?? vscode.workspace.getConfiguration('jmeter').get<number>('maxResponseBytes', 100000);
    const parser = new XMLParser(XML_PARSER_OPTIONS);
    const buf = Buffer.from(content, 'utf8');
    const samples: SampleResult[] = [];

    scanXmlSampleBlocks(buf, true, 0, (slice) => {
      try {
        const parsed = parser.parse(slice.toString('utf8'));
        const rawNode = Array.isArray(parsed?.httpSample)
          ? parsed.httpSample[0]
          : Array.isArray(parsed?.sample)
            ? parsed.sample[0]
            : parsed?.httpSample ?? parsed?.sample;
        if (rawNode) {
          samples.push(mapSample(rawNode, maxBytes));
        }
      } catch {
        // skip malformed sample node
      }
    });

    return samples;
  }

  public static parseFile(filePath: string, maxResponseBytes?: number): SampleResult[] {
    if (!fs.existsSync(filePath)) {
      return [];
    }
    const maxBytes = maxResponseBytes ?? vscode.workspace.getConfiguration('jmeter').get<number>('maxResponseBytes', 100000);
    const stats = fs.statSync(filePath);
    if (stats.size <= 5 * 1024 * 1024) {
      const content = fs.readFileSync(filePath, 'utf8');
      return this.parseString(content, maxBytes);
    }

    const fd = fs.openSync(filePath, 'r');
    try {
      return this.parseFileDescriptorSync(fd, stats.size, maxBytes);
    } finally {
      fs.closeSync(fd);
    }
  }

  public static async parseFileAsync(filePath: string, maxResponseBytes?: number): Promise<SampleResult[]> {
    if (!fs.existsSync(filePath)) {
      return [];
    }
    const maxBytes = maxResponseBytes ?? vscode.workspace.getConfiguration('jmeter').get<number>('maxResponseBytes', 100000);
    const stats = await fs.promises.stat(filePath);
    if (stats.size === 0) {
      return [];
    }

    const handle = await fs.promises.open(filePath, 'r');
    try {
      const stream = this.createStreamCollector(maxBytes);
      const readBuf = Buffer.allocUnsafe(STREAM_CHUNK_SIZE);
      let readPos = 0;

      while (readPos < stats.size) {
        const toRead = Math.min(STREAM_CHUNK_SIZE, stats.size - readPos);
        const { bytesRead } = await handle.read(readBuf, 0, toRead, readPos);
        if (bytesRead <= 0) break;
        readPos += bytesRead;
        stream.push(readBuf.subarray(0, bytesRead), readPos >= stats.size);
        await new Promise<void>((resolve) => setImmediate(resolve));
      }

      return stream.samples;
    } finally {
      await handle.close();
    }
  }

  private static parseFileDescriptorSync(fd: number, fileSize: number, maxBytes: number): SampleResult[] {
    const stream = this.createStreamCollector(maxBytes);
    const readBuf = Buffer.allocUnsafe(STREAM_CHUNK_SIZE);
    let readPos = 0;

    while (readPos < fileSize) {
      const toRead = Math.min(STREAM_CHUNK_SIZE, fileSize - readPos);
      const bytesRead = fs.readSync(fd, readBuf, 0, toRead, readPos);
      if (bytesRead <= 0) break;
      readPos += bytesRead;
      stream.push(readBuf.subarray(0, bytesRead), readPos >= fileSize);
    }

    return stream.samples;
  }

  private static createStreamCollector(maxBytes: number): {
    samples: SampleResult[];
    push: (chunk: Buffer, isEof: boolean) => void;
  } {
    const parser = new XMLParser(XML_PARSER_OPTIONS);
    const samples: SampleResult[] = [];
    let carry: Buffer = Buffer.alloc(0);
    let globalOffset = 0;
    let isCsvFormat: boolean | undefined;
    let csvHeaders: string[] | undefined;
    let retainedBodyBytes = 0;
    let retainedFailureBytes = 0;

    const recordSample = (sample: SampleResult, range: SampleSourceRange) => {
      const heavyBytes = measureSampleHeavyBytes(sample);
      const isFailure = sample.success === false;
      const withinBudget = isFailure
        ? retainedFailureBytes + heavyBytes <= MAX_RETAINED_FAILURE_BYTES
        : retainedBodyBytes + heavyBytes <= MAX_RETAINED_BODY_BYTES;

      if (withinBudget) {
        if (isFailure) {
          retainedFailureBytes += heavyBytes;
        } else {
          retainedBodyBytes += heavyBytes;
        }
      } else if (heavyBytes > 0) {
        stripSampleHeavyFields(sample);
        sampleSourceRanges.set(sample, range);
      }
      samples.push(sample);
    };

    const push = (chunk: Buffer, isEof: boolean) => {
      carry = carry.length > 0 ? Buffer.concat([carry, chunk]) : Buffer.from(chunk);

      if (isCsvFormat === undefined) {
        const nlIdx = carry.indexOf(0x0a);
        if (nlIdx === -1 && !isEof) {
          return;
        }
        const firstLine = carry.subarray(0, nlIdx >= 0 ? nlIdx : carry.length).toString('utf8');
        isCsvFormat = this.isCsv(firstLine);
        if (isCsvFormat) {
          csvHeaders = this.parseCsvLine(firstLine.trimEnd()).map((h) => h.trim());
          const skip = nlIdx >= 0 ? nlIdx + 1 : carry.length;
          globalOffset += skip;
          carry = skip < carry.length ? Buffer.from(carry.subarray(skip)) : Buffer.alloc(0);
        }
      }

      if (isCsvFormat && csvHeaders) {
        const consumed = this.consumeCsvLinesWithOffsets(carry, isEof, (line, relStart, relLen) => {
          if (!line.trim()) return;
          const sample = this.mapCsvFields(csvHeaders!, this.parseCsvLine(line), maxBytes);
          recordSample(sample, {
            offset: globalOffset + relStart,
            length: relLen,
            format: 'csv',
            csvHeaders
          });
        });
        globalOffset += consumed;
        carry = consumed < carry.length ? Buffer.from(carry.subarray(consumed)) : Buffer.alloc(0);
      } else {
        const consumed = scanXmlSampleBlocks(carry, isEof, globalOffset, (slice, fileOffset, length) => {
          try {
            const parsed = parser.parse(slice.toString('utf8'));
            const rawNode = Array.isArray(parsed?.httpSample)
              ? parsed.httpSample[0]
              : Array.isArray(parsed?.sample)
                ? parsed.sample[0]
                : parsed?.httpSample ?? parsed?.sample;
            if (rawNode) {
              recordSample(mapSample(rawNode, maxBytes), { offset: fileOffset, length, format: 'xml' });
            }
          } catch {
            // skip malformed sample node
          }
        });
        globalOffset += consumed;
        carry = consumed < carry.length ? Buffer.from(carry.subarray(consumed)) : Buffer.alloc(0);
      }
    };

    return { samples, push };
  }

  private static consumeCsvLinesWithOffsets(
    buf: Buffer,
    isEof: boolean,
    onLine: (line: string, relStart: number, relLength: number) => void
  ): number {
    let lineStart = 0;
    let inQuotes = false;
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i];
      if (b === 0x22) {
        inQuotes = !inQuotes;
      } else if (b === 0x0a && !inQuotes) {
        let end = i;
        if (end > lineStart && buf[end - 1] === 0x0d) end--;
        onLine(buf.subarray(lineStart, end).toString('utf8'), lineStart, end - lineStart);
        lineStart = i + 1;
      }
    }
    if (isEof && lineStart < buf.length) {
      let end = buf.length;
      if (end > lineStart && buf[end - 1] === 0x0d) end--;
      onLine(buf.subarray(lineStart, end).toString('utf8'), lineStart, end - lineStart);
      return buf.length;
    }
    return lineStart;
  }

  private static isCsv(content: string): boolean {
    const firstLine = content.split(/\r?\n/, 1)[0].toLowerCase();
    return firstLine.includes('timestamp') && firstLine.includes('elapsed') && firstLine.includes('responsecode');
  }

  private static parseCsv(content: string, maxResponseBytes?: number): SampleResult[] {
    const lines = content.split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (lines.length < 2) {
      return [];
    }
    const headers = this.parseCsvLine(lines[0]).map((header) => header.trim());
    const maxBytes = maxResponseBytes ?? vscode.workspace.getConfiguration('jmeter').get<number>('maxResponseBytes', 100000);
    const samples: SampleResult[] = [];

    for (let i = 1; i < lines.length; i++) {
      samples.push(this.mapCsvFields(headers, this.parseCsvLine(lines[i]), maxBytes));
    }

    return samples;
  }

  private static mapCsvFields(headers: string[], fields: string[], maxBytes: number): SampleResult {
    const get = (name: string): string | undefined => {
      const idx = headers.indexOf(name);
      if (idx < 0) return undefined;
      const val = fields[idx];
      return val !== undefined && val.trim().length > 0 ? val : undefined;
    };

    const rawBody = get('responseData');
    let responseData: string | undefined = rawBody;
    let bodyTruncated = false;
    if (rawBody && rawBody.length > maxBytes) {
      responseData = rawBody.slice(0, maxBytes);
      bodyTruncated = true;
    }
    const successValue = get('success');
    return {
      label: get('label'),
      responseCode: get('responseCode'),
      responseMessage: get('responseMessage'),
      success: successValue ? successValue.toLowerCase() === 'true' : undefined,
      elapsed: toNumber(get('elapsed')),
      latency: toNumber(get('Latency')) ?? toNumber(get('latency')),
      timestamp: toNumber(get('timeStamp')) ?? toNumber(get('timestamp')),
      thread: get('threadName'),
      url: get('URL') ?? get('url'),
      method: get('method'),
      queryString: get('queryString'),
      cookies: get('cookies'),
      requestHeader: get('requestHeader'),
      samplerData: get('samplerData'),
      responseHeader: get('responseHeader'),
      responseData,
      requestData: get('requestData'),
      bodyTruncated,
      assertions: [],
      subResults: []
    };
  }

  private static parseCsvLine(line: string): string[] {
    const fields: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"') {
          if (line[i + 1] === '"') {
            current += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          current += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        fields.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    fields.push(current);
    return fields;
  }
}

