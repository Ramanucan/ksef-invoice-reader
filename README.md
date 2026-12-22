# ksef-invoice-reader

No coding needed? Open your file in the browser: https://podglad-faktur.albatroshami.workers.dev (free, files stay on your device)

Read Polish KSeF structured invoices (*faktura ustrukturyzowana*, XML) in JavaScript. Supports the logical structures **FA(3)** (in use since 1 February 2026) and **FA(2)**. You get the seller, buyer, line items, VAT rate summary, totals, payment details, corrections and advance invoices as a plain object, plus the file's SHA-256 and the KOD I verification link.

- No dependencies (own XML parser; includes a small ZIP reader for invoice packages)
- Works in the browser and in Node.js 18+ (ES module)
- Amounts stay exactly as written in the XML (strings); sums use exact decimal arithmetic, no floating point
- Runs entirely in memory; nothing is sent anywhere

## Install

The package is not published to npm. Copy the folder into your project, or install it from a local path:

```sh
npm install ./ksef-invoice-reader
```

## Usage

```js
import { readFile } from 'node:fs/promises';
import { readInvoice } from 'ksef-invoice-reader';

const { invoice, checks, sha256, qrCodeUrl } = await readInvoice(await readFile('faktura.xml'));

invoice.schema;      // 'FA (3)'
invoice.kind;        // 'VAT' | 'KOR' | 'ZAL' | 'ROZ' | 'UPR' | 'KOR_ZAL' | 'KOR_ROZ'
invoice.number;      // P_2
invoice.issueDate;   // P_1, '2026-03-16'
invoice.currency;    // 'PLN', 'EUR', …
invoice.seller;      // { name, nip, address: { country, line1, line2 }, contacts, … }
invoice.buyer;       // same shape; euVatId / otherId for foreign buyers
invoice.lines;       // [{ no, name, quantity, unit, unitPriceNet, net, gross, vat, rate, beforeCorrection, … }]
invoice.vatSummary;  // [{ field: 'P_13_1', net, vat, vatPln, rates: ['23'], en: 'standard rate', pl: … }]
invoice.totals;      // { net: '1652.00', vat: '284.80', gross: '1936.80' }
invoice.payment;     // { dueDates, method, bankAccounts, paid, … }
invoice.annotations; // { splitPayment, reverseCharge, selfBilling, exemption, … }
invoice.correction;  // corrective invoices: { reason, type, correctedInvoices, … }

checks;              // [{ level: 'ok' | 'warn', code: 'sumTotal' | 'sellerNip' | … }]
qrCodeUrl;           // 'https://qr.ksef.mf.gov.pl/invoice/{NIP}/{DD-MM-YYYY}/{SHA-256}'
```

In the browser:

```js
import { readInvoice } from './ksef-invoice-reader/index.js';

const { invoice } = await readInvoice(await file.arrayBuffer(), { fileName: file.name });
console.log(invoice.seller.name, invoice.totals.gross, invoice.currency);
```

Synchronous parsing (no hash, no link): `parseInvoice(bytesOrString)` returns `{ invoice, checks }`.

Invoice packages downloaded from KSeF come as ZIP files:

```js
import { readInvoicesFromZip } from 'ksef-invoice-reader';

for (const item of await readInvoicesFromZip(zipBytes)) {
  if (item.error) console.log(item.fileName, item.error.code); // e.g. an UPO receipt in the package
  else console.log(item.fileName, item.invoice.number, item.ksefNumber);
}
```

### Command line

```sh
node bin/cli.js examples/sample-invoice.xml          # readable summary
node bin/cli.js examples/sample-invoice.xml --json   # full object
node bin/cli.js package.zip                          # every invoice in a ZIP
```

## API

| Function | Returns |
|---|---|
| `readInvoice(bytes, { fileName, env })` | `Promise<{ invoice, checks, sha256, qrCodeUrl, ksefNumber }>` |
| `parseInvoice(bytes)` | `{ invoice, checks }`, synchronous |
| `readInvoicesFromZip(bytes, { env, maxFiles, maxTotalSize })` | `Promise<Array<{ fileName, invoice…  } \| { fileName, error }>>` |
| `nipValid(nip)` | Polish NIP checksum |
| `ksefNumberValid(number)` / `findKsefNumber(text)` | KSeF number format and CRC-8 checksum; search in a file name |
| `qrCodeUrl(nip, issueDate, sha256, env)` | KOD I link (`env`: `prod`, `demo`, `test`) |
| `rateLabel(code, 'en' \| 'pl')` | label for a `P_12` rate code (`'zw'` → `'exempt'`) |
| `addAmounts(...strings)` | exact decimal sum as a string |
| `INVOICE_KIND`, `PAYMENT_METHOD`, `VAT_RATE`, `THIRD_PARTY_ROLE` | code lists with Polish and English labels |

`bytes` can be a `Uint8Array`, `ArrayBuffer`, Node `Buffer` or a string. Errors are thrown as `KsefError` with a `code`: `empty`, `pdf`, `zip`, `not-xml`, `xml`, `upo`, `pef`, `not-invoice`, `fa-rr`, `schema`.

`totals.net` and `totals.vat` are the sums of the `P_13_x` and `P_14_x` fields; `totals.gross` is `P_15`. For invoices in a foreign currency, `vatSummary[].vatPln` holds the VAT converted to PLN (`P_14_xW`).

## Limits

- **This is a reader, not a validator.** It does not validate against the XSD schema and does not replace KSeF's own validation. `checks` are informational: missing number or date, NIP checksum, and whether the rate summary adds up to `P_15` (VAT and UPR invoices, tolerance 0.02).
- **The KSeF number is not part of the invoice XML.** `ksefNumber` is only filled when it appears in the file name or in a JSON metadata file inside a ZIP package.
- The KOD I link is built from the file bytes as you pass them. If the XML was re-saved or re-formatted after it was sent to KSeF, the hash and the link will not match.
- KOD II (the offline certificate QR code) is not generated. There is no connection to the KSeF API.
- Not supported: FA_RR (VAT RR invoices), UBL/PEF (Peppol) invoices, UPO receipts (all rejected with a clear error code). The FA(1) namespace is recognised but FA(1) files were not tested. A `<Faktura>` in an unknown namespace is read with an `unknownSchema` warning.
- XML with a `DOCTYPE` is rejected on purpose (no entity expansion).
- No PDF output or rendering.
- Not affiliated with the Polish Ministry of Finance or KSeF.

## Tests

```sh
npm test
```

The test invoices in `test/fixtures` are invented (generator: `scripts/make-fixtures.js`; NIP `1234563218` and `1111111111` only pass the checksum) and were checked against the official FA(2)/FA(3) XSD schemas during development.

## Polski

Nie programujesz? Otwórz plik w przeglądarce: https://podglad-faktur.albatroshami.workers.dev (bezpłatnie, pliki zostają na Twoim urządzeniu)

`ksef-invoice-reader` to biblioteka JavaScript do odczytu faktur ustrukturyzowanych KSeF (XML, FA(3) i FA(2)): sprzedawca, nabywca, pozycje, podsumowanie stawek VAT, kwoty, płatność, korekty i zaliczki, a także skrót SHA-256 pliku i link KOD I. Działa w przeglądarce i w Node.js 18+, bez zależności; plik nie jest nigdzie wysyłany.

```js
import { readInvoice } from 'ksef-invoice-reader';
const { invoice } = await readInvoice(bajty);
console.log(invoice.number, invoice.seller.name, invoice.totals.gross);
```

Ograniczenia: biblioteka nie waliduje pliku względem schematu XSD i nie zastępuje walidacji KSeF. Numer KSeF nie jest zapisany w XML faktury (odczytujemy go tylko z nazwy pliku lub metadanych paczki ZIP). Faktury VAT RR, UBL/PEF i UPO nie są obsługiwane. Biblioteka nie ma związku z Ministerstwem Finansów.

## License

MIT © 2026 emirdesing
