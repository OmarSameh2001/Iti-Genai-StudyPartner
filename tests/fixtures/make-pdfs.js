// Writes the small PDFs used by ingest.spec.js: node tests/fixtures/make-pdfs.js
import { writeFileSync } from "node:fs";

/** A PDF file from its objects, numbered from 1; the first is the catalog. */
function pdf(objects, trailer = "") {
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, "0");
  });
  const start = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((offset) => `${offset} 00000 n \n`).join("");
  return `${body}trailer\n<</Size ${objects.length + 1}/Root 1 0 R${trailer}>>\nstartxref\n${start}\n%%EOF\n`;
}

/** One page for each content stream, all using the font in object 3. */
function document(font, streams, extra = [], trailer = "") {
  const first = 4 + extra.length;
  const kids = streams.map((_, index) => `${first + index * 2} 0 R`).join(" ");
  const pages = streams.flatMap((stream, index) => [
    `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 3 0 R>>>>/Contents ${first + index * 2 + 1} 0 R>>`,
    `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`,
  ]);
  const root = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Kids[${kids}]/Count ${streams.length}>>`, font];
  return pdf([...root, ...extra, ...pages], trailer);
}

const helvetica = "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>";
const show = (text) => `BT /F1 12 Tf 72 720 Td ${text} Tj ET`;
const save = (name, content) => writeFileSync(new URL(name, import.meta.url), content, "latin1");

// Page 2 is blank, so page numbers must come from the file, not from counting text.
save(
  "three-pages.pdf",
  document(helvetica, [show("(Routers forward packets between networks.)"), "", show("(Switches forward frames inside one network.)")]),
);

// Words broken at the end of a line, and a name whose hyphen must stay.
save(
  "hyphen.pdf",
  document(helvetica, [
    "BT /F1 12 Tf 72 720 Td (Routers connect net-) Tj 0 -14 Td (works, and so does Wi-) Tj 0 -14 Td (Fi.) Tj ET",
  ]),
);

// Japanese text in a predefined encoding: readable only with a table from cmaps/.
save(
  "cmap.pdf",
  document(
    "<</Type/Font/Subtype/Type0/BaseFont/HeiseiMin-W3/Encoding/UniJIS-UCS2-H/DescendantFonts[4 0 R]>>",
    [show("<65E5672C8A9E>")],
    [
      "<</Type/Font/Subtype/CIDFontType0/BaseFont/HeiseiMin-W3/CIDSystemInfo<</Registry(Adobe)/Ordering(Japan1)/Supplement 2>>/FontDescriptor 5 0 R>>",
      "<</Type/FontDescriptor/FontName/HeiseiMin-W3/Flags 4/FontBBox[0 -200 1000 900]/ItalicAngle 0/Ascent 900/Descent -200/CapHeight 700/StemV 80>>",
    ],
  ),
);

// Arabic as most programs write it: glyph numbers in the order drawn, left to
// right, with a ToUnicode table of the font's own, so cmaps/ is not needed.
const drawn = [..."\u0627\u0628\u062d\u0631\u0645"]; // "marhaba", last letter first
const code = (number) => number.toString(16).padStart(4, "0");
const toUnicode = [
  "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
  "1 begincodespacerange <0000> <FFFF> endcodespacerange",
  `${drawn.length} beginbfchar`,
  ...drawn.map((letter, index) => `<${code(index + 1)}> <${code(letter.codePointAt(0))}>`),
  "endbfchar endcmap end end",
].join("\n");
save(
  "arabic.pdf",
  document(
    "<</Type/Font/Subtype/Type0/BaseFont/Arial/Encoding/Identity-H/DescendantFonts[4 0 R]/ToUnicode 6 0 R>>",
    [show(`<${drawn.map((_, index) => code(index + 1)).join("")}>`)],
    [
      "<</Type/Font/Subtype/CIDFontType2/BaseFont/Arial/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>/FontDescriptor 5 0 R/DW 500>>",
      "<</Type/FontDescriptor/FontName/Arial/Flags 4/FontBBox[0 -200 1000 900]/ItalicAngle 0/Ascent 900/Descent -200/CapHeight 700/StemV 80>>",
      `<</Length ${toUnicode.length}>>\nstream\n${toUnicode}\nendstream`,
    ],
  ),
);

// Asks for a password: the stored check values match no password we would try.
const hex = "5a".repeat(32);
save(
  "encrypted.pdf",
  document(
    helvetica,
    [show("(Secret)")],
    [`<</Filter/Standard/V 1/R 2/O<${hex}>/U<${hex}>/P -4>>`],
    `/Encrypt 4 0 R/ID[<${"01".repeat(16)}><${"01".repeat(16)}>]`,
  ),
);

save("damaged.pdf", "%PDF-1.4\nThis file was cut short and has nothing a reader can use.\n");
