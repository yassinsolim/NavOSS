import { describe, expect, it } from 'vitest';

import {
  DerError,
  derChildren,
  encodeOid,
  findCertificateExtension,
  parseDer,
} from '../src/der.js';

/** Wraps content in a DER element with a short- or long-form length, as certificates do. */
function withTag(tag: number, value: Uint8Array): Uint8Array {
  const header = [tag];
  if (value.length > 127) {
    const lengthBytes: number[] = [];
    let remaining = value.length;
    while (remaining > 0) {
      lengthBytes.unshift(remaining & 0xff);
      remaining >>= 8;
    }
    header.push(0x80 | lengthBytes.length, ...lengthBytes);
  } else {
    header.push(value.length);
  }
  return Uint8Array.from([...header, ...value]);
}

function join(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((length, part) => length + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Extension ::= SEQUENCE { extnID OID, critical BOOLEAN OPTIONAL, extnValue OCTET STRING } */
function extensionWithOid(oid: string, ...content: Uint8Array[]): Uint8Array {
  return withTag(0x30, join([withTag(0x06, encodeOid(oid)), ...content]));
}

/**
 * The shape `certificate.raw` has: CERTIFICATE { TBSCertificate, signatureAlgorithm, signature },
 * where the TBS carries the [3] extensions wrapper after its version and serial.
 */
function certificateWithExtensions(...extensionBytes: Uint8Array[]): Uint8Array {
  const tbs = withTag(
    0x30,
    join([
      withTag(0x02, new Uint8Array([1])), // version INTEGER, present so [3] is not first
      // extensionWithOid already builds the SEQUENCE; the [3] wrapper holds the list directly.
      withTag(0xa3, withTag(0x30, join(extensionBytes))),
    ]),
  );
  return withTag(
    0x30,
    join([
      tbs,
      withTag(0x06, encodeOid('1.2.840.113549.1.1.11')), // signatureAlgorithm
      withTag(0x03, new Uint8Array([0])), // signature BIT STRING
    ]),
  );
}

describe('parseDer', () => {
  it('reads a short-form SEQUENCE and rejects truncated input', () => {
    expect(parseDer(new Uint8Array([0x30, 0x03, 0x02, 0x01, 0x05]))).toEqual({
      tag: 0x30,
      value: new Uint8Array([0x02, 0x01, 0x05]),
    });
    expect(() => parseDer(new Uint8Array([0x30, 0x02, 0x01]))).toThrow(DerError);
  });

  it('reads long-form lengths and rejects a length beyond the container', () => {
    const long = withTag(0x04, new Uint8Array(300).fill(7));
    expect(parseDer(long).value).toHaveLength(300);
    // The header claims two length octets but only one follows.
    expect(() => parseDer(new Uint8Array([0x04, 0x82, 0x01, 0x00, 0x01]))).toThrow(DerError);
  });

  it('rejects indefinite lengths, high tag numbers, and unsupported width', () => {
    expect(() => parseDer(new Uint8Array([0x04, 0x80]))).toThrow(/length/);
    expect(() => parseDer(new Uint8Array([0x1f, 0x42, 0x01]))).toThrow(/High-tag/);
    expect(() =>
      parseDer(new Uint8Array([0x04, 0x88, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06])),
    ).toThrow(/length/);
  });
});

describe('derChildren', () => {
  it('walks siblings and refuses primitive elements', () => {
    const sequence = parseDer(withTag(0x30, withTag(0x02, new Uint8Array([1]))));
    expect(derChildren(sequence)).toHaveLength(1);
    expect(() => derChildren(parseDer(new Uint8Array([0x02, 0x01, 0x01])))).toThrow(
      /not constructed/,
    );
  });
});

describe('encodeOid', () => {
  it('encodes the first arc combined and later arcs in base 128', () => {
    expect([...encodeOid('2.5.4.3')]).toEqual([0x55, 0x04, 0x03]);
    expect([...encodeOid('1.2.840.113549.1.1.1')]).toEqual([
      0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01,
    ]);
  });
});

describe('findCertificateExtension', () => {
  const APPLE_NONCE_OID = '1.2.840.113635.100.8.2';
  const nonce = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);

  it('returns the payload of the requested extension', () => {
    const certificate = certificateWithExtensions(
      extensionWithOid('2.5.4.3', withTag(0x04, new Uint8Array([9]))),
      extensionWithOid(APPLE_NONCE_OID, withTag(0x04, nonce)),
    );
    expect(findCertificateExtension(certificate, APPLE_NONCE_OID)).toEqual(nonce);
  });

  it('skips the criticality flag and returns undefined for a missing extension', () => {
    const certificate = certificateWithExtensions(
      extensionWithOid(
        '2.5.4.3',
        new Uint8Array([0x01, 0x01, 0xff]), // critical BOOLEAN TRUE
        withTag(0x04, new Uint8Array([7])),
      ),
    );
    expect(findCertificateExtension(certificate, '1.2.3.4')).toBeUndefined();
  });

  it('reads the Apple nonce shape: SEQUENCE { [1] EXPLICIT OCTET STRING }', () => {
    const sixteenBytes = new Uint8Array(16).fill(0xab);
    // The payload app-attest.ts receives: the extnValue OCTET STRING, re-parsed as DER.
    const payload = withTag(0x30, withTag(0xa1, withTag(0x04, sixteenBytes)));
    const certificate = certificateWithExtensions(
      extensionWithOid(APPLE_NONCE_OID, withTag(0x04, payload)),
    );
    const extension = findCertificateExtension(certificate, APPLE_NONCE_OID);
    expect(extension).toBeDefined();
    if (extension === undefined) throw new Error('APPLE_NONCE_OID extension is missing.');
    const [tagged] = derChildren(parseDer(extension));
    expect(tagged?.tag).toBe(0xa1);
    const [octets] = tagged === undefined ? [] : derChildren(tagged);
    expect(octets?.value).toEqual(sixteenBytes);
  });
});
