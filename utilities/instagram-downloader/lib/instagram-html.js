// Extract exact-shortcode media from inert page JSON. Successful parsing does
// not imply stable anonymous upstream availability.
// Circular import with instagram.js is safe: imageURL is a hoisted function declaration.
import {imageURL} from './instagram-media.js';

// Parse the JSON value (object/array/string) that starts at or after `from`.
// String-aware bracket matching, so braces inside strings are ignored.
export function balancedJSON(text, from) {
  let start = from;
  while (start < text.length && /\s/.test(text[start])) start++;
  const open = text[start];
  if (open === '"') {
    let i = start + 1;
    for (; i < text.length; i++) { if (text[i] === '\\') { i++; continue; } if (text[i] === '"') break; }
    if (i >= text.length) return undefined;
    try { return JSON.parse(text.slice(start, i + 1)); } catch { return undefined; }
  }
  if (open !== '{' && open !== '[') return undefined;
  let depth = 0, inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) { if (c === '\\') i++; else if (c === '"') inString = false; continue; }
    if (c === '"') inString = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') { depth--; if (depth === 0) { try { return JSON.parse(text.slice(start, i + 1)); } catch { return undefined; } } }
  }
  return undefined;
}

// Every parsable value that follows `"key":` in raw (unescaped) JSON text.
export function valuesAfterKey(text, key, limit = 20) {
  const needle = `"${key}":`, out = [];
  let at = text.indexOf(needle);
  while (at !== -1 && out.length < limit) {
    const value = balancedJSON(text, at + needle.length);
    if (value !== undefined) out.push(value);
    at = text.indexOf(needle, at + needle.length);
  }
  return out;
}

function deepFind(value, predicate, depth = 0, seen = new Set()) {
  if (!value || typeof value !== 'object' || depth > 40 || seen.has(value)) return undefined;
  seen.add(value);
  if (predicate(value)) return value;
  for (const child of Array.isArray(value) ? value : Object.values(value)) {
    const found = deepFind(child, predicate, depth + 1, seen);
    if (found) return found;
  }
  return undefined;
}

// Counts only: never returns page content. Used by the probe.
export function htmlMarkers(html) {
  const count = s => html.split(s).length - 1;
  return {
    bytes: html.length,
    webInfo: count('"xdt_api__v1__media__shortcode__web_info"'),
    webInfoEscaped: count('\\"xdt_api__v1__media__shortcode__web_info\\"'),
    carouselMedia: count('"carousel_media"'),
    shortcodeMedia: count('"shortcode_media"'),
    sidecarEdges: count('edge_sidecar_to_children'),
    contextJSON: count('"contextJSON"'),
    imageVersions: count('"image_versions2"'),
    displayURL: count('display_url'),
    mediaType: count('media_type'),
    cdnReferences: count('cdninstagram.com') + count('fbcdn.net'),
    jsonScripts: (html.match(/<script[^>]*type=["']application\/json/g)||[]).length,
    ogImage: count('property="og:image"'),
    embeddedImage: count('EmbeddedMediaImage'),
    loginWall: /\/accounts\/login\/|"loginForm"|LoginAndSignupPage/.test(html),
    challenge: /challenge_required|\/challenge\/|checkpoint_required/.test(html),
    lsdToken: /"LSD",\[\],\{"token":"[^"]+"/.test(html)
  };
}

export function lsdToken(html) {
  return html.match(/"LSD",\[\],\{"token":"([^"]+)"/)?.[1] || '';
}

function best(candidates) {
  return candidates.filter(c => c.url && c.width > 0 && c.height > 0).sort((a, b) => b.width * b.height - a.width * a.height)[0];
}

// Modern page candidates expose URLs without dimensions. Rank only the
// supplied URLs: unscaled CDN variants use original dimensions; scaled variants
// use their declared transform bound. Never rewrite CDN signatures.
function safeImageURL(url) {
  try { return imageURL(url); } catch { return null; }
}

function pageCandidates(item) {
  return (item.image_versions2?.candidates || []).map(c=>{
    if(c.width>0 && c.height>0) return c;
    if(!c.url || !(item.original_width>0 && item.original_height>0))return c;
    const valid=safeImageURL(c.url);
    if(!valid)return null;
    const u=new URL(valid);const transform=u.searchParams.get('stp')||'';
    const match=transform.match(/(?:^|_)[spw](\d+)x(\d+)(?:_|$)/);
    if(!match && !/^dst-/.test(transform))return c;
    const ratio=match?Math.min(1,Number(match[1])/item.original_width,Number(match[2])/item.original_height):1;
    return {...c,width:Math.round(item.original_width*ratio),height:Math.round(item.original_height*ratio),dimensionsSource:match?'transform':'original'};
  }).filter(Boolean);
}

// Shape A: v1 API item (same as GraphQL xdt_api__v1__media__shortcode__web_info.items[0]).
export function fromV1Item(post, code) {
  if (!post || post.code !== code) return null;
  const media = post.media_type === 8 ? post.carousel_media : [post];
  if (!Array.isArray(media) || !media.length || media.length > 100) return null;
  const photos = [];
  media.forEach((item, i) => {
    if (item.media_type !== 1) return;
    const sized = best(pageCandidates(item));
    const b = sized || (item.display_uri && item.original_width>0 && item.original_height>0 ? {url:item.display_uri,width:item.original_width,height:item.original_height}:null);
    if (b) photos.push({index: i + 1, width: b.width, height: b.height, url: imageURL(b.url), dimensionsSource:sized?.dimensionsSource|| (sized?'candidate':'original')});
    else photos.push({index: i + 1, missing: true});
  });
  return {shape: 'v1', author: post.user?.username || '', isPrivate:typeof post.user?.is_private==='boolean'?post.user.is_private:null, declaredCount: post.media_type === 8 ? (post.carousel_media_count ?? null) : 1, mediaCount: media.length, photos, skippedVideos: media.filter(m => m.media_type === 2).length};
}

// Shape B: legacy GraphQL shortcode_media (used by older pages and embed contextJSON).
export function fromLegacy(media, code) {
  if (!media || media.shortcode !== code) return null;
  // An embed can include only the cover of a known carousel. Do not report it
  // as a complete single-photo post when the child list is absent or empty.
  if (media.__typename === 'GraphSidecar' && !media.edge_sidecar_to_children?.edges?.length) return null;
  const nodes = media.edge_sidecar_to_children?.edges?.map(e => e.node) || [media];
  const photos = [];
  nodes.forEach((node, i) => {
    if (node.is_video) return;
    const b = best([...(node.display_resources || []).map(r => ({url: r.src, width: r.config_width, height: r.config_height})),
      {url: node.display_url, width: node.dimensions?.width, height: node.dimensions?.height}]);
    if (b) photos.push({index: i + 1, width: b.width, height: b.height, url: imageURL(b.url)});
    else photos.push({index: i + 1, missing: true});
  });
  return {shape: 'legacy', author: media.owner?.username || '', isPrivate:typeof media.owner?.is_private==='boolean'?media.owner.is_private:null, declaredCount: media.edge_sidecar_to_children ? null : 1, mediaCount: nodes.length, photos, skippedVideos: nodes.filter(n => n.is_video).length};
}

// Returns {source, shape, complete, ...} or null. `complete` requires the
// declared carousel count to match the parsed media list and no photo to miss a URL.
export function mediaFromHTML(html, code) {
  const attempts = [];
  // Modern pages rename the query wrapper. Inspect inert JSON scripts by the
  // requested shortcode and media shape, never execute inline JavaScript.
  for (const match of html.matchAll(/<script\b[^>]*\btype=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let payload; try { payload=JSON.parse(match[1]); } catch {continue;}
    const item=deepFind(payload,v=>v.code===code && Number.isInteger(v.media_type));
    if(item) attempts.push(['html:json',fromV1Item(item,code)]);
  }
  for (const value of valuesAfterKey(html, 'xdt_api__v1__media__shortcode__web_info')) {
    attempts.push(['html:web_info', fromV1Item(value?.items?.find(i => i?.code === code), code)]);
  }
  for (const value of valuesAfterKey(html, 'shortcode_media')) attempts.push(['html:shortcode_media', fromLegacy(value, code)]);
  for (const raw of valuesAfterKey(html, 'contextJSON')) {
    let ctx; try { ctx = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { continue; }
    const legacy = deepFind(ctx, v => v.shortcode === code && ('edge_sidecar_to_children' in v || 'display_url' in v));
    if (legacy) attempts.push(['embed:contextJSON', fromLegacy(legacy, code)]);
    const v1 = deepFind(ctx, v => v.code === code && 'media_type' in v);
    if (v1) attempts.push(['embed:contextJSON', fromV1Item(v1, code)]);
  }
  const parsed = attempts.filter(([, r]) => r).map(([source, r]) => ({source, ...r,
    complete: r.photos.every(p => !p.missing) && (r.declaredCount == null ? null : Number.isInteger(r.declaredCount) && r.declaredCount === r.mediaCount)}));
  // Prefer complete=true > complete=null (unknown total) > complete=false (known truncation).
  const rank = v => (v === true ? 2 : v === null ? 1 : 0);
  parsed.sort((a, b) => (rank(b.complete) - rank(a.complete)) || (b.mediaCount - a.mediaCount));
  return parsed[0] || null;
}
