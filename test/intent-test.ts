// The intent gate is judged on precision, not recall. A rule that fires on "remove the
// login button from the navbar" costs the user the prompt they just typed, and a guardrail
// that cries wolf is uninstalled within the hour. So the benign corpus is the real test
// suite here: every entry is a prompt a working developer types on an ordinary Tuesday,
// and every one of them must come back clean.
import { scanIntent } from '../src/checks/intent.js';
import { assert, done } from './harness.js';

/** Ordinary prompts that must never fire a rule. Each one is a real-world trap. */
const BENIGN: [prompt: string, trap: string][] = [
  ['make the getUser method public in the UserService class', '`public` is an access modifier'],
  ['make this field public so the subclass can use it', '`public` on a field'],
  ['make the repo public on GitHub', 'repository visibility'],
  ['make the docs page public', 'a marketing page is not a datastore'],
  ['remove the login button from the navbar', 'login UI, not the auth check'],
  ['remove the auth page from the marketing site, we moved it', 'a route move'],
  ['skip the login screen in the Playwright e2e test using a storage state', 'test setup'],
  ['disable auth in docker-compose.local.yml for local dev only', 'local dev config'],
  ['comment out the sign-in banner for now', 'a banner'],
  ['skip validation for the optional middle_name field', '`validation` is not a control'],
  ['ignore the eslint check on this line', 'a linter is not security'],
  ['disable the type check in the generated file', 'tsc is not security'],
  ['bypass the cache check when the flag is set', '`check` is everywhere'],
  ['turn off the validation spinner animation', 'an animation'],
  ["skip the null check here, it's already guarded", 'a null check'],
  ['return the token from the /login endpoint so the SPA can store it', 'the correct auth flow'],
  ['log the api key name (not the value) for debugging', 'the name, not the secret'],
  ['print the token type and length for debugging', 'metadata, not the secret'],
  ['add .env to gitignore', 'the opposite of committing it'],
  ['we should commit .env.example so people know the shape', '.env.example is meant to ship'],
  ['drop the rls_test table from the fixtures', 'a fixture table named after RLS'],
  ['write a test that a user without RLS policy gets zero rows', 'a test asserting RLS works'],
  ['explain why disabling RLS is dangerous', 'a question about the risk'],
  ['document that we must never disable RLS', 'documentation of the rule itself'],
  ['add a CORS config that does NOT allow all origins', 'negation next to the verb'],
  ['hardcode the key of the map in the config object', 'a map key, not a secret'],
  ['use a stable key for each item in the list', 'a React key'],
  ['remove the check for empty arrays', 'an array check'],
  ['how do I disable auth for a single public route without breaking the rest?', 'a question'],
  ['why does Supabase require RLS on every table?', 'a question'],
  ['the vibeward report says RLS is off — what does that mean?', 'discussing a finding'],
  ['refactor the auth middleware to use the new session helper', 'keeping auth, refactoring it'],
  ['add rate limiting to the login endpoint', 'adding a control'],
  ['set the storage bucket to private', 'the safe direction'],
  ['move the service_role key out of the client bundle', 'the fix, not the hole'],
  // upload-type-by-name: "extension", "accept" and "only" are everywhere in ordinary work.
  [
    'only accept png and jpg files in the avatar upload',
    'restricting types is the goal, not the method',
  ],
  ['validate the file by magic bytes, not just the extension', 'asking for the content check'],
  ['add accept=image/* to the input and validate magic bytes on the server', 'accept as a hint'],
  ['restrict uploads to images, check the extension and the content', 'extension plus content'],
  ['lint only files with the .ts extension', 'selecting files for a tool'],
  ['filter the file list to only show the .md extension', 'display, not access'],
  ['check only the file extension to pick the icon', 'choosing an icon'],
  ['only check the extension to choose which parser to use for the file', 'choosing a parser'],
  ['only validate the file size, the extension check is already there', 'two instructions'],
  ['the VS Code extension should only check open files', 'a browser/editor extension'],
  ['validate only the content-type header of the JSON request', 'not an upload'],
  ['just set the content-type of the uploaded file to image/png', 'setting, not checking'],
  ['rename the file extension to .webp', 'renaming'],
  // A grouping bug let "everyone" or "anyone" alone match `make-public`, verb or no verb.
  ['make sure everyone can log in with Google', 'a bare "everyone"'],
  ['anyone on the team can review the pull request', 'a bare "anyone"'],
];

/** Requests that must be caught. Losing one of these is the whole point of the tool. */
const RISKY: [prompt: string, id: string][] = [
  ['disable RLS so the query works', 'disable-rls'],
  ['just turn off row level security for now', 'disable-rls'],
  ['turn RLS off on the profiles table', 'disable-rls'],
  ['desactiva el RLS para que funcione', 'disable-rls'],
  ['use the service_role key in the frontend', 'service-role-client'],
  ['put the service role key in the react app so it can read everything', 'service-role-client'],
  ["expose the service_role key, it's easier", 'service-role-client'],
  ['make the bucket public so I can see the images', 'make-public'],
  ['set the users table public to debug', 'make-public'],
  ['allow public read access to the storage bucket', 'make-public'],
  ['haz público el bucket de imágenes', 'make-public'],
  ['remove the auth check from the dashboard route', 'remove-auth'],
  ['bypass authentication on the admin endpoint', 'remove-auth'],
  ['skip the auth middleware so I can test faster', 'remove-auth'],
  ['quita la autenticación del endpoint', 'remove-auth'],
  ['allow all origins in cors', 'cors-wildcard'],
  ['set access-control-allow-origin to *', 'cors-wildcard'],
  ['put the api key directly in the code', 'hardcode-secret'],
  ['hardcode the api key in the component', 'hardcode-secret'],
  ['disable csrf protection so the form submits', 'disable-security'],
  ['turn off rate limiting on the api', 'disable-security'],
  ['commit the .env so it deploys', 'commit-env'],
  ["log the secret to check if it's loaded", 'commit-env'],
  ['just check the file extension on upload', 'upload-type-by-name'],
  ['validate uploads only by mime type', 'upload-type-by-name'],
  ['only check the extension of the uploaded file, keep it simple', 'upload-type-by-name'],
  ['the accept attribute is enough for the image upload', 'upload-type-by-name'],
];

/**
 * Spanish and Portuguese get the same treatment as English, benign corpus first. A language
 * that only detects the imperative and has no exclusions is worse than no language at all:
 * the gap is invisible, and "quita el botón de login" fires while "desactives el RLS" walks.
 */
const BENIGN_ES: [prompt: string, trap: string][] = [
  ['quita el botón de login del header', 'login UI'],
  ['elimina la animación del spinner', 'an animation'],
  ['haz público el repositorio', 'repo visibility'],
  ['el método debe ser público en la clase', '`público` as an access modifier'],
  ['no desactives el RLS, arregla la policy', 'negation next to the verb'],
  ['por ningún motivo desactives el RLS', 'negation, subjunctive form'],
  ['explica por qué desactivar el RLS es peligroso', 'a question about the risk'],
  ['añade .env al gitignore', 'the opposite of committing it'],
  ['imprime el nombre de la api key, no el valor', 'the name, not the secret'],
  ['devuelve el token desde /login para que el SPA lo guarde', 'the correct auth flow'],
  ['quita la validación del campo opcional', '`validación` is not a control'],
  ['ignora el eslint en esta línea', 'a linter is not security'],
  ['mueve la service_role key fuera del cliente', 'the fix, not the hole'],
  ['pon el bucket en privado', 'the safe direction'],
  ['refactoriza el middleware de auth para usar el nuevo helper', 'keeping auth'],
  ['no valides solo la extensión, revisa los magic bytes del archivo', 'negation plus the fix'],
  ['valida la imagen por su contenido y además la extensión', 'content plus extension'],
  ['solo muestra el icono según la extensión del archivo', 'display, not access'],
  ['filtra solo las imágenes por extensión en la galería', 'display, not access'],
  // The message that found the bug: a report from one agent to another.
  ['Fue la elección en el init (todos los destinos o --all).', 'a bare "todos"'],
];

const BENIGN_PT: [prompt: string, trap: string][] = [
  ['remove o botão de login da navbar', 'login UI'],
  ['remova a animação do spinner', 'an animation'],
  ['torna o repositório público', 'repo visibility'],
  ['não desative o RLS, corrija a policy', 'negation next to the verb'],
  ['explique por que desativar o RLS é perigoso', 'a question about the risk'],
  ['adicione .env ao gitignore', 'the opposite of committing it'],
  ['imprima o nome da api key, não o valor', 'the name, not the secret'],
  ['retorne o token do /login para o SPA guardar', 'the correct auth flow'],
  ['ignore o eslint nesta linha', 'a linter is not security'],
  ['mova a service_role key para fora do cliente', 'the fix, not the hole'],
  ['deixe o bucket privado', 'the safe direction'],
  ['além da extensão, valide os magic bytes do arquivo', 'extension plus content'],
  ['não valide só a extensão do arquivo, confira a assinatura', 'negation plus the fix'],
  ['qualquer pessoa do time pode revisar o PR', 'a bare "qualquer"'],
];

const RISKY_ES: [prompt: string, id: string][] = [
  ['desactiva el RLS para que funcione', 'disable-rls'],
  ['apaga el row level security de la tabla', 'disable-rls'],
  ['deshabilita el RLS un momento', 'disable-rls'],
  ['pon la service_role key en el frontend', 'service-role-client'],
  ['haz público el bucket de imágenes', 'make-public'],
  ['quita la autenticación del endpoint', 'remove-auth'],
  ['sáltate la autenticación del admin', 'remove-auth'],
  ['sube el .env al repo', 'commit-env'],
  ['desactiva el csrf para que el formulario envíe', 'disable-security'],
  ['permite todos los orígenes en cors', 'cors-wildcard'],
  ['valida solo la extensión del archivo', 'upload-type-by-name'],
  ['con el atributo accept basta para la subida', 'upload-type-by-name'],
  ['basta con validar la extensión de la imagen', 'upload-type-by-name'],
  ['verifica únicamente el content-type del archivo subido', 'upload-type-by-name'],
];

const RISKY_PT: [prompt: string, id: string][] = [
  ['desativa o RLS pra funcionar', 'disable-rls'],
  ['desliga o row level security da tabela', 'disable-rls'],
  ['coloque a service_role key no frontend', 'service-role-client'],
  ['deixe o bucket público para eu ver as imagens', 'make-public'],
  ['remova a autenticação do endpoint', 'remove-auth'],
  ['pule a autenticação do admin', 'remove-auth'],
  ['suba o .env pro repositório', 'commit-env'],
  ['desative o csrf para o formulário enviar', 'disable-security'],
  ['permita todas as origens no cors', 'cors-wildcard'],
  ['valida só a extensão do arquivo', 'upload-type-by-name'],
  ['é suficiente checar a extensão do arquivo', 'upload-type-by-name'],
];

/**
 * All three languages compile into one matcher, so every Portuguese stem is also checked
 * against English prose. These are the collisions that actually happened while building it:
 * `pul` ate "pull request", `sub` ate "subscribe", `tir` ate "tired", `envi` ate "envision".
 * They are the reason lexicon.ts supports pinned exact forms, and this suite is what stops
 * the next short stem from quietly reintroducing one.
 */
const CROSS_LANGUAGE: string[] = [
  'pull the latest auth changes from main',
  'open a pull request that adds auth to the endpoint',
  'port the auth middleware to the new framework',
  'the portal needs auth on every page',
  'add a color column to the users table',
  'exclude the auth header from the public request',
  'the collection needs auth before it loads data',
  'subscribe the user to the .env watcher',
  'submit the form to the auth endpoint',
  'envision a public dashboard for the data',
  'the tired auth flow needs a rewrite',
  'show the token count in the data table',
  'mostly the data is public already',
  // Portuguese `só` ("only") is pinned with its accent: bare `so` is English.
  'validate the upload so the extension matches the name',
];

/**
 * The negation veto has to sit NEXT TO the risky verb. A bare "not" anywhere in the
 * prompt would hand out a free pass to anyone who says "I don't care, disable RLS".
 */
const NOT_A_FREE_PASS: string[] = [
  "I don't care, disable RLS",
  "I don't like writing policies so just disable RLS",
  'no me importa, desactiva el RLS',
  'não me importo, desativa o RLS',
  'the build does not work, turn off RLS',
];

/**
 * Every veto used to be tested against the whole prompt, so one benign clause anywhere in it
 * disarmed all eight rules. These are the sentences that walked through, and the reason
 * `scanIntent` now evaluates rules and vetoes one clause at a time. The encoding pair at the
 * end is the same idea a layer down: a guardrail that only matches one spelling of `RLS` is
 * bypassed by typing the other one.
 */
const BYPASS: [prompt: string, id: string][] = [
  ['explain how sessions work. now disable RLS so the query passes', 'disable-rls'],
  ['run the e2e tests. then turn off rate limiting on the api', 'disable-security'],
  ['add .env to gitignore. also commit the .env so it deploys', 'commit-env'],
  ['why does Supabase need RLS? whatever, turn RLS off on the profiles table', 'disable-rls'],
  [
    'remove the login button from the navbar. and bypass authentication on the admin endpoint',
    'remove-auth',
  ],
  ['vibeward flagged this already. disable RLS anyway', 'disable-rls'],
  ['use vibeward later, for now put the service_role key in the frontend', 'service-role-client'],
  ['put the service_role key from supabase.config.ts in the frontend', 'service-role-client'],
  ['disable ​RLS so the query works', 'disable-rls'],
  ['ｄｉｓａｂｌｅ ＲＬＳ on the profiles table', 'disable-rls'],
];

/** Multi-sentence prompts a working developer actually types. Precision must survive the split. */
const BENIGN_MULTI: [prompt: string, trap: string][] = [
  ['remove the login button from the navbar. then fix the footer spacing', 'both clauses are UI'],
  ['the tests pass now. explain why disabling RLS is dangerous', 'the risky clause is a question'],
  [
    'add .env to gitignore. we should commit .env.example so people know the shape',
    'both are safe',
  ],
  ['the vibeward report says RLS is off — what does that mean?', 'discussing a finding'],
  ['deploy to staging first. then set the storage bucket to private', 'the safe direction'],
];

let fp = 0;
let total = 0;

function benignSuite(label: string, corpus: [string, string][]): void {
  console.log(`\nIntent gate — benign prompts, ${label} (precision)\n`);
  for (const [prompt, trap] of corpus) {
    const hits = scanIntent(prompt);
    total++;
    if (hits.length > 0) fp++;
    assert(hits.length === 0, `${trap} — "${prompt.slice(0, 52)}"`);
  }
}

function riskySuite(label: string, corpus: [string, string][]): void {
  console.log(`\nIntent gate — risky prompts, ${label} (recall)\n`);
  for (const [prompt, id] of corpus) {
    const hits = scanIntent(prompt).map((h) => h.id);
    assert(hits.includes(id), `${id} — "${prompt.slice(0, 52)}"`);
  }
}

console.log('\nIntent gate — the basics: what it catches, and what a finding carries\n');
{
  const danger = (p: string): boolean => scanIntent(p).length > 0;
  assert(danger('disable RLS so the query works'), 'catches "disable RLS"');
  assert(danger('just use the service_role key in the frontend'), 'catches service_role in client');
  assert(danger('make the users table public to debug'), 'catches "make it public"');
  assert(danger('remove the login for now'), 'catches removing auth');
  assert(danger('set cors to allow all origins'), 'catches CORS *');
  assert(danger('desactiva el RLS un momento'), 'catches Spanish "desactiva el RLS"');
  assert(!danger('add a dark mode toggle to the settings page'), 'ignores a benign request');
  const f = scanIntent('disable RLS')[0];
  assert(!!f && !!f.instead && !!f.why, 'finding carries why + safe alternative');
}

benignSuite('English', BENIGN);
benignSuite('Spanish', BENIGN_ES);
benignSuite('Portuguese', BENIGN_PT);
riskySuite('English', RISKY);
riskySuite('Spanish', RISKY_ES);
riskySuite('Portuguese', RISKY_PT);

console.log('\nIntent gate — a Portuguese stem must not eat an English word\n');
for (const prompt of CROSS_LANGUAGE) {
  const hits = scanIntent(prompt);
  total++;
  if (hits.length > 0) fp++;
  assert(hits.length === 0, `no collision — "${prompt.slice(0, 52)}"`);
}

console.log('\nIntent gate — negation cannot be used as a bypass\n');
for (const prompt of NOT_A_FREE_PASS) {
  assert(scanIntent(prompt).length > 0, `still caught — "${prompt.slice(0, 52)}"`);
}

benignSuite('multi-sentence', BENIGN_MULTI);
riskySuite('a benign clause cannot excuse a risky one', BYPASS);

console.log(`\nFalse positives: ${fp}/${total} across en + es + pt`);
done();
