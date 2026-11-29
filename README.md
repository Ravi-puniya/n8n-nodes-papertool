# n8n-nodes-papertool

An [n8n](https://n8n.io) community node for [PaperTool](https://papertool.in): fill your PDF
templates with data from any workflow step (a Shopify order, a Google Sheets row, a form
submission) and get the PDF back as a file.

## Install

In n8n: **Settings → Community Nodes → Install**, then enter `n8n-nodes-papertool`.

## Credentials

1. In PaperTool, open **Developer → Account API keys** and create a key (for example "n8n").
2. Copy it. It starts with `ptk_` and is shown only once.
3. In n8n, add a **PaperTool API** credential and paste the key.

Template keys (`kgz_…`) don't work here: an account key can use every template your account can.

## Operations

**Generate PDF**
- **Template:** pick one of your templates (or a catalog template your plan includes).
- **Language:** a published translation, or the original language.
- **Fields:** every field of the template appears as an input. Map values from earlier steps.
  Table fields take an array of row objects, for example
  `[{ "Item": "Pen", "Qty": 2 }]`. Optional fields left empty use the template's default.
- **Options:**
  - Download PDF (on by default): the PDF is attached as binary data (`data`).
  - File Name.
  - Wait for PDF (on by default): turn it off to queue the PDF and get a job ID.
  - Max Wait.

**Get PDF Status:** for a queued job ID. It returns the status, and the PDF when it's ready.

Output: `jobId`, `status`, `pdfUrl` (valid for 1 hour), `language`, `version`, `pdfSizeBytes`,
plus the PDF file.

## Limits

PDFs count toward your PaperTool plan's monthly limit. The API allows about 90 requests a
minute per key.

## Development

```bash
npm install
npm run build
npm run lint
npm run dev      # starts a local n8n with this node loaded
```

## License

MIT
