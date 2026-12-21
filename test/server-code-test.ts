// Server-side code: framework headers, server actions, ORMs and file uploads.
// Synthetic data only: no real secrets, and nothing external is touched.

import {
  checkNextConfigHeaders,
  checkServerActionAuth,
  checkExportFormulaInjection,
} from '../src/checks/backend.js';
import { checkUploadValidation, hasFileInput } from '../src/checks/uploads.js';
import { scanWriteMoment } from '../src/guard/moments.js';
import { folderCoverage } from '../src/scanners/folder.js';
import { assert, done } from './harness.js';

console.log('\n1. Server-side backend checks (framework + ORM archetype)');
{
  // (a) Next.js security headers
  assert(
    checkNextConfigHeaders('next.config.ts', 'export default {};')?.id ===
      'nextjs_no_security_headers',
    'flags a next.config with no security headers',
  );
  assert(
    checkNextConfigHeaders('next.config.ts', 'export default { async headers(){ return [] } };') ===
      null,
    'no flag when headers() is present',
  );
  assert(checkNextConfigHeaders('src/foo.ts', 'whatever') === null, 'only fires on next.config');

  // (b) server action / route mutation without an auth guard
  assert(
    (
      checkServerActionAuth(
        'app/items/actions.ts',
        '"use server";\nawait prisma.item.delete({ where: { id } });',
      )?.id ?? ''
    ).startsWith('unguarded_mutation_'),
    'flags a server mutation with no auth guard',
  );
  assert(
    checkServerActionAuth(
      'app/items/actions.ts',
      '"use server";\nawait requireRole("admin");\nawait prisma.item.delete({});',
    ) === null,
    'no flag when requireRole guards the mutation',
  );
  assert(
    checkServerActionAuth(
      'app/login/actions.ts',
      '"use server";\nconst u = await prisma.user.findUnique({ where: { dni } });',
    ) === null,
    'no flag on a read-only action (no mutation) — low false positives',
  );
  assert(
    checkServerActionAuth('lib/util.ts', 'await prisma.item.delete({})') === null,
    'no flag outside a server action / route handler',
  );

  // (c) CSV formula injection. A spreadsheet library stores text as text; CSV is where a
  // leading `=` becomes a formula, and the hand-rolled escaper that only doubles quotes is the
  // usual way it happens.
  const handRolled = [
    'export function escapeCell(value: string | number | null): string {',
    '  const str = value == null ? "" : String(value);',
    '  if (/[",\\n]/.test(str)) return `"${str.replace(/"/g, \'""\')}"`;',
    '  return str;',
    '}',
  ].join('\n');
  const csv = checkExportFormulaInjection('apps/web/src/lib/csv.ts', handRolled);
  assert(
    csv?.id.startsWith('formula_injection_') === true,
    'flags a hand-rolled CSV escaper that only quotes',
  );
  assert(csv?.source === 'apps/web/src/lib/csv.ts:3', 'and names the line of the escaper');
  assert(
    /Leave numbers as numbers/.test(csv?.why ?? '') && /montos? negativo/.test(csv?.es?.why ?? ''),
    'the advice does not turn negative amounts into text',
  );
  assert(
    checkExportFormulaInjection(
      'app/api/export/route.ts',
      'import { stringify } from "csv-stringify/sync";\nres.send(stringify(rows));',
    )?.id.startsWith('formula_injection_') === true,
    'flags a CSV library export with no neutralisation',
  );
  assert(
    checkExportFormulaInjection(
      'app/api/export/route.ts',
      'import ExcelJS from "exceljs";\nsheet.addRow({ a: it.descripcion });',
    ) === null,
    'an exceljs export alone is not flagged: a string cell is stored as text',
  );
  assert(
    checkExportFormulaInjection(
      'app/api/export/route.ts',
      handRolled +
        '\n// neutralise formula prefixes\nconst safe = (v) => /^[=+\\-@]/.test(v) ? "\'" + v : v;',
    ) === null,
    'no flag when the formula prefix is handled',
  );
}

console.log('\n2. File uploads — a type check the sender writes is not a check');
{
  // Every one of these trusts the extension, the `accept` attribute or the declared MIME type,
  // and nothing else. One per stack, because the hole looks different in each.
  const TRUSTS_THE_NAME: [name: string, path: string, src: string][] = [
    [
      'multer fileFilter on mimetype',
      'routes/upload.js',
      "const upload = multer({ fileFilter: (req, file, cb) => {\n  if (['image/png','image/jpeg'].includes(file.mimetype)) cb(null, true);\n}});",
    ],
    [
      'multer, extension read on one line and compared on the next',
      'routes/upload.js',
      "const multer = require('multer');\nconst ext = path.extname(file.originalname).toLowerCase();\nif (ext !== '.png') return cb(new Error('bad'));",
    ],
    [
      'Next.js route handler on File.type',
      'app/api/upload/route.ts',
      "export async function POST(req) {\n  const data = await req.formData();\n  const file = data.get('file') as File;\n  if (!file.type.startsWith('image/')) return new Response('no', { status: 400 });\n}",
    ],
    [
      'browser-direct Supabase upload guarded only by accept',
      'src/components/Avatar.tsx',
      '<input type="file" accept="image/*" onChange={(e) => supabase.storage.from(\'avatars\').upload(p, e.target.files[0])} />',
    ],
    [
      'Firebase uploadBytes guarded by files[0].type',
      'src/Upload.tsx',
      "if (!e.target.files[0].type.startsWith('image/')) return;\nawait uploadBytes(ref, e.target.files[0]);",
    ],
    [
      'an extension regex on originalname',
      'server/upload.ts',
      "app.post('/u', upload.single('f'), (req, res) => { if (!/\\.(jpe?g|png)$/i.test(req.file.originalname)) return res.sendStatus(400); });",
    ],
    [
      "Flask's documented ALLOWED_EXTENSIONS pattern",
      'app.py',
      "f = request.files['file']\nif f.filename.rsplit('.', 1)[1].lower() in ALLOWED_EXTENSIONS:\n    f.save(p)",
    ],
    [
      'FastAPI UploadFile.content_type',
      'main.py',
      'async def up(file: UploadFile):\n    if file.content_type not in ("image/png", "image/jpeg"):\n        raise HTTPException(400)',
    ],
    [
      "PHP $_FILES['type']",
      'upload.php',
      "if ($_FILES['f']['type'] == 'image/png') { move_uploaded_file($_FILES['f']['tmp_name'], $dst); }",
    ],
    [
      'Go part header Content-Type',
      'upload.go',
      'file, header, _ := r.FormFile("f")\nif header.Header.Get("Content-Type") != "image/png" { return }',
    ],
  ];
  for (const [name, path, src] of TRUSTS_THE_NAME) {
    const f = checkUploadValidation(path, src);
    assert(
      (f?.id ?? '').startsWith('upload_type_by_name_') && f?.cwe === 'CWE-434',
      `flags: ${name}`,
    );
  }

  const f = checkUploadValidation('app/api/upload/route.ts', TRUSTS_THE_NAME[2]![2]);
  assert(f?.source === 'app/api/upload/route.ts:4', 'points at the line that makes the check');
  assert(
    Boolean(f?.evidence?.includes("file.type.startsWith('image/')")),
    'and quotes it as evidence',
  );

  // The false-positive corpus. Each one is a correct handler, or not an upload check at all.
  const CORRECT: [name: string, path: string, src: string][] = [
    [
      'file-type reads the bytes after the MIME check',
      'routes/upload.js',
      "import { fileTypeFromBuffer } from 'file-type';\nconst multer = require('multer');\nif (!ALLOWED.includes(file.mimetype)) return;\nconst t = await fileTypeFromBuffer(buf);",
    ],
    [
      'a hand-rolled PNG signature check',
      'app/api/upload/route.ts',
      "const data = await req.formData();\nconst file = data.get('f') as File;\nif (file.type !== 'image/png') return;\nconst b = new Uint8Array(await file.arrayBuffer());\nconst isPng = b[0] === 0x89 && b[1] === 0x50;",
    ],
    [
      'sharp decodes the image, which fails on anything that is not one',
      'routes/upload.js',
      "const multer = require('multer');\nif (file.mimetype !== 'image/png') return;\nawait sharp(file.buffer).resize(200).toBuffer();",
    ],
    [
      'PHP finfo',
      'upload.php',
      "$fi = new finfo(FILEINFO_MIME_TYPE);\nif ($_FILES['f']['type'] == 'image/png') move_uploaded_file($a, $b);",
    ],
    [
      'Go http.DetectContentType',
      'upload.go',
      'file, header, _ := r.FormFile("f")\nif header.Header.Get("Content-Type") != "image/png" { return }\nct := http.DetectContentType(buf)',
    ],
    [
      'python-magic',
      'app.py',
      "import magic\nf = request.files['file']\nif f.mimetype not in ALLOWED: abort(400)",
    ],
    [
      'the extension read only to NAME the stored file',
      'routes/upload.js',
      "const multer = require('multer');\nconst storage = multer.diskStorage({ filename: (req, file, cb) => cb(null, uuid() + path.extname(file.originalname)) });",
    ],
    [
      'the declared type passed through, not compared',
      'src/lib/upload.ts',
      "await supabase.storage.from('docs').upload(path, file, { contentType: file.type });",
    ],
    [
      'a reducer comparing action.type next to req.files',
      'src/store.ts',
      "if (action.type === 'upload/start') return { ...s };\nconst files = req.files;",
    ],
    [
      'a login form comparing profile.type',
      'app/api/login/route.ts',
      "const data = await req.formData();\nif (userProfile.type === 'admin') redirect('/admin');",
    ],
    [
      'an extension check with no upload anywhere',
      'src/util.ts',
      "if (path.extname(p) === '.md') render(p);",
    ],
  ];
  for (const [name, path, src] of CORRECT) {
    assert(checkUploadValidation(path, src) === null, `silent: ${name}`);
  }

  // The guard sees the same thing before the file exists, and says what to do instead of
  // falling through to the generic "rotate the key" advice.
  const risks = scanWriteMoment({
    filePath: 'app/api/upload/route.ts',
    content: TRUSTS_THE_NAME[2]![2],
  });
  const risk = risks.find((r) => r.id.startsWith('upload_type_by_name_'));
  assert(Boolean(risk), 'guard: a pending write of the handler is caught at the action moment');
  assert(
    Boolean(risk && /magic bytes|first bytes/.test(risk.instead) && !/rotate/i.test(risk.instead)),
    'guard: and the advice is about the content check, not about rotating a key',
  );
  assert(
    scanWriteMoment({ filePath: 'test/upload.test.ts', content: TRUSTS_THE_NAME[2]![2] }).length ===
      0,
    'guard: a test fixture is left alone',
  );

  // Coverage: the folder scan says it looked; the URL scan can only ever say it could not.
  const cov = folderCoverage({
    dir: '.',
    filesScanned: 3,
    migrations: 0,
    supabaseContext: false,
    supabaseExport: false,
  });
  assert(
    cov.find((e) => e.id === 'upload_validation')?.status === 'checked',
    'a folder scan reports upload validation as checked',
  );
  assert(
    hasFileInput('jsx("input",{type:"file",accept:"image/*"})'),
    'a compiled JSX file input is seen',
  );
  assert(hasFileInput('<input name="a" type=file>'), 'an HTML file input is seen');
  assert(!hasFileInput('<input type="text"> {type:"files"}'), 'other inputs are not');
}

done();
