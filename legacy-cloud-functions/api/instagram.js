import { getStore } from '@edgeone/pages-blob';
import { makeInstagram } from '../../server/instagram.mjs';
import { publicOrigin } from '../../server/request.mjs';

export default async function onRequest({ request }) {
  const production = publicOrigin(request) === 'https://tools.auspex-ai.cn';
  const store = getStore(production ? 'toolbox-instagram-v1' : 'toolbox-instagram-preview-v1');
  return makeInstagram(store)(request);
}
