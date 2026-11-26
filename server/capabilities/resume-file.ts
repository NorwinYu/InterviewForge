import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { ocrImage } from './ocr'

export interface ResumeExtractOpts {
  /** Injected by the API layer when a DeepSeek key is available; used for images & scanned PDFs. */
  ocr?: (buffer: Buffer, filename: string) => Promise<{ text: string; engine: string }>
}

/** Extract text from Markdown/TXT/PDF/DOCX/images without adding native Node dependencies. */
export async function extractResumeText(file: File, opts: ResumeExtractOpts = {}): Promise<{ text: string; sourceName: string; format: string; ocrHint?: boolean }> {
  const sourceName = file.name || 'resume'
  const ext = path.extname(sourceName).toLowerCase()
  const buf = Buffer.from(await file.arrayBuffer())
  if (buf.length > 12 * 1024 * 1024) throw Object.assign(new Error('resume file must be under 12 MB'), { status: 413 })
  if (ext === '.md' || ext === '.markdown' || ext === '.txt' || ext === '') {
    return { text: buf.toString('utf8'), sourceName, format: ext.replace('.', '') || 'text' }
  }
  const tmp = path.join(os.tmpdir(), `ifg-resume-${Date.now()}-${Math.random().toString(36).slice(2)}${ext}`)
  fs.writeFileSync(tmp, buf)
  try {
    if (ext === '.pdf') {
      const out = spawnSync('pdftotext', ['-layout', tmp, '-'], { encoding: 'utf8', timeout: 20_000 })
      if (out.error) throw Object.assign(new Error('pdftotext is not available on this host'), { status: 503 })
      if (out.status !== 0) throw Object.assign(new Error(`PDF extraction failed: ${(out.stderr || '').slice(0, 200)}`), { status: 400 })
      const text = String(out.stdout ?? '')
      if (text.trim().length < 20 && (process.env.IFG_OCR_CMD || opts.ocr)) {
        const ocrOut = opts.ocr ? await opts.ocr(buf, sourceName).catch(() => null) : null
        if (ocrOut?.text) return { text: ocrOut.text, sourceName, format: 'ocr:pdf' }
        return { text: text.trim(), sourceName, format: 'pdf', ocrHint: true }
      }
      return { text, sourceName, format: 'pdf' }
    }
    if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(ext)) {
      try {
        if (opts.ocr) {
          const out = await opts.ocr(buf, sourceName)
          if (out.text) return { text: out.text, sourceName, format: `ocr:${ext.replace('.', '')}` }
        }
        const out = ocrImage(buf, sourceName)
        return { text: out.text, sourceName, format: `ocr:${ext.replace('.', '')}` }
      } catch (err: any) {
        throw Object.assign(new Error(String(err?.message ?? err).slice(0, 200)), { status: 400 })
      }
    }
    if (ext === '.docx') {
      const script = `import sys, zipfile, html\nfrom xml.etree import ElementTree as ET\nz = zipfile.ZipFile(sys.argv[1])\nxml = z.read('word/document.xml')\nroot = ET.fromstring(xml)\nns = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}\nfor p in root.iter('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}p'):\n    style = p.find('.//w:pStyle', ns)\n    sv = style.get('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}val') if style is not None else ''\n    text = ''.join(t.text or '' for t in p.iter('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}t'))\n    if not text.strip():\n        continue\n    if sv and sv.lower().startswith('heading'):\n        level = ''.join(ch for ch in sv if ch.isdigit()) or '2'\n        print('#' * min(4, max(1, int(level))) + ' ' + text)\n    else:\n        print(text)`
      const out = spawnSync(process.env.IFG_PYTHON ?? 'python3', ['-c', script, tmp], { encoding: 'utf8', timeout: 20_000 })
      if (out.error) throw Object.assign(new Error('Python 3 is required for DOCX extraction'), { status: 503 })
      if (out.status !== 0) throw Object.assign(new Error(`DOCX extraction failed: ${(out.stderr || '').slice(0, 200)}`), { status: 400 })
      return { text: String(out.stdout ?? ''), sourceName, format: 'docx' }
    }
    throw Object.assign(new Error(`unsupported resume format: ${ext}`), { status: 400 })
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}
