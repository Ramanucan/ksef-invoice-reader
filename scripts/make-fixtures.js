// Regenerates the invented invoice XML files in this folder. All data is fictitious:
// NIP 1234563218 and 1111111111 only satisfy the checksum, names are marked "dane fikcyjne".
// Usage: node scripts/make-fixtures.js
import { writeFileSync } from 'node:fs';

const FA3 = 'http://crd.gov.pl/wzor/2025/06/25/13775/';
const FA2 = 'http://crd.gov.pl/wzor/2023/06/29/12648/';
const SELLER_NIP = '1234563218';
const BUYER_NIP = '1111111111';

function crc8(s) {
  let c = 0;
  for (let i = 0; i < s.length; i++) {
    c ^= s.charCodeAt(i);
    for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
  }
  return c.toString(16).toUpperCase().padStart(2, '0');
}
const ksefNo = (nip, date, id) => { const b = `${nip}-${date}-${id}`; return `${b}-${crc8(b)}`; };
export const CORRECTED_KSEF = ksefNo(SELLER_NIP, '20260316', '0A1B2C3D4E5F');

const header = (ns, code, variant, created) => `<?xml version="1.0" encoding="UTF-8"?>
<Faktura xmlns="${ns}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <Naglowek>
    <KodFormularza kodSystemowy="${code}" wersjaSchemy="1-0E">FA</KodFormularza>
    <WariantFormularza>${variant}</WariantFormularza>
    <DataWytworzeniaFa>${created}</DataWytworzeniaFa>
    <SystemInfo>ksef-invoice-reader test generator (dane fikcyjne)</SystemInfo>
  </Naglowek>
  <Podmiot1>
    <DaneIdentyfikacyjne>
      <NIP>${SELLER_NIP}</NIP>
      <Nazwa>Przykładowa Pracownia Sp. z o.o. (dane fikcyjne)</Nazwa>
    </DaneIdentyfikacyjne>
    <Adres>
      <KodKraju>PL</KodKraju>
      <AdresL1>ul. Przykładowa 1</AdresL1>
      <AdresL2>00-001 Miasto</AdresL2>
    </Adres>
    <DaneKontaktowe>
      <Email>biuro@example.com</Email>
    </DaneKontaktowe>
  </Podmiot1>`;

const buyerPl = (fa3) => `
  <Podmiot2>
    <DaneIdentyfikacyjne>
      <NIP>${BUYER_NIP}</NIP>
      <Nazwa>Firma Testowa S.A. (dane fikcyjne)</Nazwa>
    </DaneIdentyfikacyjne>
    <Adres>
      <KodKraju>PL</KodKraju>
      <AdresL1>ul. Testowa 2</AdresL1>
      <AdresL2>00-002 Miasto</AdresL2>
    </Adres>
    <NrKlienta>K/0001</NrKlienta>${fa3 ? '\n    <JST>2</JST>\n    <GV>2</GV>' : ''}
  </Podmiot2>`;

const annotations = (split) => `
    <Adnotacje>
      <P_16>2</P_16>
      <P_17>2</P_17>
      <P_18>2</P_18>
      <P_18A>${split ? 1 : 2}</P_18A>
      <Zwolnienie>
        ${split ? '<P_19>1</P_19>\n        <P_19A>art. 43 ust. 1 pkt 29 lit. b ustawy o VAT</P_19A>' : '<P_19N>1</P_19N>'}
      </Zwolnienie>
      <NoweSrodkiTransportu>
        <P_22N>1</P_22N>
      </NoweSrodkiTransportu>
      <P_23>2</P_23>
      <PMarzy>
        <P_PMarzyN>1</P_PMarzyN>
      </PMarzy>
    </Adnotacje>`;

const row = (no, name, unit, qty, price, net, rate, extra = '') => `
    <FaWiersz>
      <NrWierszaFa>${no}</NrWierszaFa>
      <P_7>${name}</P_7>
      <P_8A>${unit}</P_8A>
      <P_8B>${qty}</P_8B>
      <P_9A>${price}</P_9A>
      <P_11>${net}</P_11>
      <P_12>${rate}</P_12>${extra}
    </FaWiersz>`;

const pay = (due) => `
    <Platnosc>
      <TerminPlatnosci>
        <Termin>${due}</Termin>
      </TerminPlatnosci>
      <FormaPlatnosci>6</FormaPlatnosci>
      <RachunekBankowy>
        <NrRB>00000000000000000000000000</NrRB>
        <NazwaBanku>Bank Przykładowy (dane fikcyjne)</NazwaBanku>
      </RachunekBankowy>
    </Platnosc>`;

const footer = `
  <Stopka>
    <Informacje>
      <StopkaFaktury>Dane na tej fakturze są fikcyjne i służą tylko do testów.</StopkaFaktury>
    </Informacje>
  </Stopka>
</Faktura>
`;

// 1) FA(3) VAT: rates 23 / 8 / 5 / zw, split payment, 23% total 1200 + 276
const fa3Vat = header(FA3, 'FA (3)', 3, '2026-03-16T09:15:00Z') + buyerPl(true) + `
  <Fa>
    <KodWaluty>PLN</KodWaluty>
    <P_1>2026-03-16</P_1>
    <P_1M>Miasto</P_1M>
    <P_2>FV/2026/03/0001</P_2>
    <P_6>2026-03-16</P_6>
    <P_13_1>1200.00</P_13_1>
    <P_14_1>276.00</P_14_1>
    <P_13_2>40.00</P_13_2>
    <P_14_2>3.20</P_14_2>
    <P_13_3>112.00</P_13_3>
    <P_14_3>5.60</P_14_3>
    <P_13_7>300.00</P_13_7>
    <P_15>1936.80</P_15>` + annotations(true) + `
    <RodzajFaktury>VAT</RodzajFaktury>` +
  row(1, 'Krzesło dębowe „Źdźbło”', 'szt.', 2, '450.00', '900.00', '23') +
  row(2, 'Usługa montażu', 'godz.', 2.5, '120.00', '300.00', '23') +
  row(3, 'Transport', 'usł.', 1, '40.00', '40.00', '8') +
  row(4, 'Książka „Stolarstwo”', 'szt.', 2, '56.00', '112.00', '5') +
  row(5, 'Szkolenie zawodowe', 'usł.', 1, '300.00', '300.00', 'zw') +
  pay('2026-03-30') + `
  </Fa>` + footer;

// 2) FA(3) corrective invoice: one chair returned (before/after rows)
const fa3Kor = header(FA3, 'FA (3)', 3, '2026-04-02T09:15:00Z') + buyerPl(true) + `
  <Fa>
    <KodWaluty>PLN</KodWaluty>
    <P_1>2026-04-02</P_1>
    <P_2>FK/2026/04/0001</P_2>
    <P_13_1>-450.00</P_13_1>
    <P_14_1>-103.50</P_14_1>
    <P_15>-553.50</P_15>` + annotations(false) + `
    <RodzajFaktury>KOR</RodzajFaktury>
    <PrzyczynaKorekty>Zwrot jednego krzesła</PrzyczynaKorekty>
    <TypKorekty>2</TypKorekty>
    <DaneFaKorygowanej>
      <DataWystFaKorygowanej>2026-03-16</DataWystFaKorygowanej>
      <NrFaKorygowanej>FV/2026/03/0001</NrFaKorygowanej>
      <NrKSeF>1</NrKSeF>
      <NrKSeFFaKorygowanej>${CORRECTED_KSEF}</NrKSeFFaKorygowanej>
    </DaneFaKorygowanej>` +
  row(1, 'Krzesło dębowe „Źdźbło”', 'szt.', 2, '450.00', '900.00', '23', '\n      <StanPrzed>1</StanPrzed>') +
  row(2, 'Krzesło dębowe „Źdźbło”', 'szt.', 1, '450.00', '450.00', '23') + `
  </Fa>` + footer;

// 3) FA(3) in EUR to an EU buyer: 0 WDT + 23% with VAT converted to PLN (P_14_1W)
const fa3Eur = header(FA3, 'FA (3)', 3, '2026-06-10T09:15:00Z') + `
  <Podmiot2>
    <DaneIdentyfikacyjne>
      <KodUE>DE</KodUE>
      <NrVatUE>123456789</NrVatUE>
      <Nazwa>Beispiel GmbH (fiktive Daten)</Nazwa>
    </DaneIdentyfikacyjne>
    <Adres>
      <KodKraju>DE</KodKraju>
      <AdresL1>Beispielstraße 1</AdresL1>
      <AdresL2>00000 Stadt</AdresL2>
    </Adres>
    <JST>2</JST>
    <GV>2</GV>
  </Podmiot2>
  <Fa>
    <KodWaluty>EUR</KodWaluty>
    <P_1>2026-06-10</P_1>
    <P_2>FV/EU/2026/06/0001</P_2>
    <P_6>2026-06-10</P_6>
    <P_13_1>100.00</P_13_1>
    <P_14_1>23.00</P_14_1>
    <P_14_1W>98.00</P_14_1W>
    <P_13_6_2>1000.00</P_13_6_2>
    <P_15>1123.00</P_15>
    <KursWalutyZ>4.2609</KursWalutyZ>` + annotations(false) + `
    <RodzajFaktury>VAT</RodzajFaktury>` +
  row(1, 'Wooden chair (krzesło)', 'szt.', 10, '100.00', '1000.00', '0 WDT', '\n      <KursWaluty>4.2609</KursWaluty>') +
  row(2, 'Storage in Poland (magazynowanie)', 'mies.', 1, '100.00', '100.00', '23', '\n      <KursWaluty>4.2609</KursWaluty>') + `
  </Fa>` + footer;

// 4) FA(2) VAT (older structure, still found in archives)
const fa2Vat = header(FA2, 'FA (2)', 2, '2025-11-20T09:15:00Z') + buyerPl(false) + `
  <Fa>
    <KodWaluty>PLN</KodWaluty>
    <P_1>2025-11-20</P_1>
    <P_2>FV/2025/11/0001</P_2>
    <P_6>2025-11-20</P_6>
    <P_13_1>899.00</P_13_1>
    <P_14_1>206.77</P_14_1>
    <P_13_8>200.00</P_13_8>
    <P_15>1305.77</P_15>` + annotations(false) + `
    <RodzajFaktury>VAT</RodzajFaktury>` +
  row(1, 'Regał sosnowy', 'szt.', 1, '899.00', '899.00', '23') +
  row(2, 'Usługa poza krajem', 'usł.', 1, '200.00', '200.00', 'np') +
  pay('2025-12-04') + `
  </Fa>` + footer;

const dir = new URL('../test/fixtures/', import.meta.url);
for (const [name, xml] of Object.entries({ 'fa3-vat.xml': fa3Vat, 'fa3-correction.xml': fa3Kor, 'fa3-eur.xml': fa3Eur, 'fa2-vat.xml': fa2Vat })) {
  writeFileSync(new URL(name, dir), xml);
  console.log('written', name);
}
writeFileSync(new URL('../../examples/sample-invoice.xml', dir), fa3Vat);
