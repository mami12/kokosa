import {generateKeyPairSync} from 'node:crypto';

const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const privateJwk=privateKey.export({format:'jwk'});
const publicJwk=publicKey.export({format:'jwk'});
const toBytes=value=>Buffer.from(value,'base64url');
const publicRaw=Buffer.concat([Buffer.from([4]),toBytes(publicJwk.x),toBytes(publicJwk.y)]);
console.log('WEB_PUSH_VAPID_PUBLIC_KEY='+publicRaw.toString('base64url'));
console.log('WEB_PUSH_VAPID_PRIVATE_KEY='+privateJwk.d);
console.log('WEB_PUSH_VAPID_SUBJECT=mailto:admin@your-domain.com');
console.log('\nKeep the private key secret. Set all three variables in the production server environment.');
