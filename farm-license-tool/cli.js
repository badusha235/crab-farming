const { createLicense } = require('./signer');

const args = process.argv.slice(2);
if (args.length < 3) {
  console.log('Usage: node cli.js "<Client Name>" "<Device ID>" <Months> [--block]');
  process.exit(1);
}

const blocked = args.includes('--block');
const res = createLicense({
  client: args[0],
  deviceId: args[1],
  months: blocked ? 0 : args[2],
  blocked
});

console.log('\n--- LICENSE GENERATED ---');
console.log('Client   :', res.payload.c);
console.log('Device ID:', res.payload.d);
console.log('Expires  :', res.payload.b ? 'BLOCKED / REVOKED' : res.payload.e);
console.log('\nCode (send on WhatsApp):\n');
console.log(res.code);
console.log('\nRemote JSON (optional for http://bmaker.in/licenses/' + res.payload.d + '.json):');
console.log(JSON.stringify({ deviceId: res.payload.d, code: res.code, blocked: res.payload.b }, null, 2));
