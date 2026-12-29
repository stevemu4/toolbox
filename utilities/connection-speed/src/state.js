'use strict';

/**
 * @typedef {{down:number, ping:number, coldPing?:number, bytes:number, date:string, protocol?:string}} Domestic
 * @typedef {{ip: string, region: string, date: string}} Baseline
 * @typedef {Baseline & {colo: string, http?: string, tls?: string}} Identity
 * @typedef {{code: string, title: string, detail: string}} RouteResult
 * @typedef {{p50:number, p90:number, p95:number, max:number, min:number, jitter:number, coldMs:number|null, warmP50:number|null, count:number}} LatencySummary
 * @typedef {{delta:number|null, grade:string, label:string, tone:'ok'|'warn'|'danger'|'muted'}} BloatResult
 * @typedef {{downLoadedP50:number|null, upLoadedP50:number|null, downBloat:number|null, upBloat:number|null, delta:number|null, grade:string, label:string, tone:'ok'|'warn'|'danger'|'muted'}} BufferbloatReport
 * @typedef {{dnsMs:number|null, tcpMs:number|null, tlsMs:number|null, ttfbMs:number|null, serverProcMs:number|null, netEstMs:number|null, reused:boolean|null, protocol:string, timingVisible:boolean}} TimingBreakdown
 * @typedef {{id: string, date: string, scope?:string, idleCount?:number, mode?: string, label?: string, domestic?:Domestic|null, down: number,
 *   up: number, ping: number, p90?: number, p95?: number, maxPing?: number, coldPing?: number|null, jitter?: number,
 *   bufferbloat?: BufferbloatReport | null, protocol?: string, serverProcMs?: number|null, bgDisturbed?: boolean,
 *   bytes?: number, ip?: string, colo?: string, region?: string, endIdentity?: Identity | null, route?: RouteResult, baseline?: Baseline | null}} SpeedRecord
 * @typedef {{name: string, down: number, up: number, seconds: number}} SpeedMode
 * @typedef {{begin: () => Promise<void>, end: (result: string) => void}} SpeedAnalytics
 * @typedef {{id: string, name: string, family: 'anthropic'|'openai'|'google'|'infra', url: string, traceUrl?: string,
 *   layer: 'api-gateway'|'edge-trace'|'opaque-web', layerLabel: string, method: 'GET'|'HEAD', mode: 'cors'|'no-cors',
 *   expectAuthError?: 'openai'|'gemini'}} AiTargetDef
 * @typedef {{phase: string, round: number, targetId: string, targetName: string, family: string, layer: string,
 *   code: string, state: string, verified: boolean, reachable: boolean, severity: 'ok'|'warn'|'danger'|'muted',
 *   ms: number, cold?: boolean, detail?: string, ip?: string, region?: string, colo?: string, http?: string, tls?: string,
 *   timing?: TimingBreakdown | null, bgHidden?: boolean}} AiSample
 * @typedef {{ipv4: Array<{provider:string, ok:boolean, ip:string, ms:number, error?:string}>,
 *   ipv6: Array<{provider:string, ok:boolean, ip:string, ms:number, error?:string}>,
 *   v4Consistent: boolean|null, v6Exposed: boolean, v6Ips: string[]}} IpStackResult
 * @typedef {{rounds: number, googleOk: number, cfOk: number, srflxV4: string[], srflxV6: string[],
 *   hostMdnsCount: number, hostPrivateExposed: boolean, relayCount: number, states: string[], samples: AiSample[]}} WebRtcResult
 * @typedef {{tested: boolean, ok: boolean, dnsGeo: string, ednsGeo: string, hasEdns: boolean, matchesExitRegion: boolean|null, ms: number, detail: string}} DnsProbeResult
 * @typedef {{isoDate:string, scope?:string,services?:Array<{id:string,ok:number,n:number,ms:number|null}>,date:string, label: string, profile: string, verifiedRate: string, reachableRate: string,
 *   rate: string, p50: number|null, p95: number|null, jitter: number|null, maxConsecFail: number,
 *   egressConsistent: boolean|null, region: string, detail: string, signature: string, bgDisturbed: boolean,
 *   confidence: string}} AiCheckRecord
 * @typedef {{'ai-run':HTMLButtonElement, 'ai-stop':HTMLButtonElement, 'ai-progress':HTMLProgressElement,
 *   'ai-profile':HTMLSelectElement, 'ai-ipstack':HTMLInputElement, 'ai-udp':HTMLInputElement, 'ai-dns':HTMLInputElement,
 *   'ai-clear':HTMLButtonElement, 'ai-csv':HTMLButtonElement, 'ai-md':HTMLButtonElement, 'ai-json':HTMLButtonElement,
 *   'suite-quick':HTMLButtonElement, 'suite-deep':HTMLButtonElement, 'suite-stop':HTMLButtonElement,
 *   'node-preset-add':HTMLButtonElement, 'privacy-mask':HTMLInputElement,
 *   mode: HTMLSelectElement, target: HTMLSelectElement, 'cn-confirm':HTMLInputElement, 'cn-save':HTMLButtonElement,
 *   reference: HTMLSelectElement, candidate: HTMLSelectElement, progress: HTMLProgressElement, label: HTMLInputElement,
 *   'baseline-confirm': HTMLInputElement, start: HTMLButtonElement, stop: HTMLButtonElement,
 *   'save-baseline': HTMLButtonElement, copy: HTMLButtonElement, 'copy-all': HTMLButtonElement}} SpeedControls
 */

/** @template {string} K
 *  @param {K} id
 *  @returns {K extends keyof SpeedControls ? SpeedControls[K] : HTMLElement}
 */
function $(id) {
  const element = document.getElementById(id);
  if (!element) throw Error('缺少测速控件 ' + id);
  return /** @type {K extends keyof SpeedControls ? SpeedControls[K] : HTMLElement} */ (element);
}

/** @param {string} id */
function optEl(id) {
  return document.getElementById(id);
}

const sides = /** @type {const} */ (['reference', 'candidate']);
const analytics = () => /** @type {Window & {toolboxAnalytics?: SpeedAnalytics}} */ (window).toolboxAnalytics;
const API = 'https://speed.cloudflare.com';
const KEY = 'vpn-speed-history-v1';
const BASE_KEY = 'vpn-speed-baseline-v1';
const CN_KEY = 'toolbox-cn-direct-v1';
const AI_KEY = 'toolbox-ai-checks-v1';
const PRESET_KEY = 'toolbox-node-presets-v1';
const CN_URL = 'https://cdn.npmmirror.com/packages/typescript/5.9.3/typescript-5.9.3.tgz';

/** @type {Record<string, SpeedMode>} */
const modes = {
  light: { name: '省流量', seconds: 4, down: 6e6, up: 2e6 },
  quick: { name: '快速', seconds: 6, down: 40e6, up: 16e6 },
  standard: { name: '标准', seconds: 12, down: 160e6, up: 64e6 },
};

/** @type {AiTargetDef[]} */
const AI_TARGETS = [
  { id: 'claude-web', name: 'Claude 网页', family: 'anthropic', url: 'https://claude.ai/cdn-cgi/trace', layer: 'edge-trace', layerLabel: '边缘 Trace', method: 'GET', mode: 'cors' },
  { id: 'anthropic-api', name: 'Anthropic API', family: 'anthropic', url: 'https://api.anthropic.com/cdn-cgi/trace', layer: 'edge-trace', layerLabel: '边缘 Trace', method: 'GET', mode: 'cors' },
  { id: 'chatgpt-web', name: 'ChatGPT 网页', family: 'openai', url: 'https://chatgpt.com/cdn-cgi/trace', layer: 'edge-trace', layerLabel: '边缘 Trace', method: 'GET', mode: 'cors' },
  { id: 'openai-api', name: 'OpenAI API', family: 'openai', url: 'https://api.openai.com/v1/models', traceUrl: 'https://api.openai.com/cdn-cgi/trace', layer: 'api-gateway', layerLabel: '应用网关', method: 'GET', mode: 'cors', expectAuthError: 'openai' },
  { id: 'codex-auth', name: 'OpenAI 登录域', family: 'openai', url: 'https://auth.openai.com/cdn-cgi/trace', layer: 'edge-trace', layerLabel: '鉴权 Trace', method: 'GET', mode: 'cors' },
  { id: 'gemini-web', name: 'Gemini 网页', family: 'google', url: 'https://gemini.google.com/', layer: 'opaque-web', layerLabel: '跨域受限', method: 'HEAD', mode: 'no-cors' },
  { id: 'gemini-api', name: 'Gemini API', family: 'google', url: 'https://generativelanguage.googleapis.com/v1beta/models', layer: 'api-gateway', layerLabel: '应用网关', method: 'GET', mode: 'cors', expectAuthError: 'gemini' },
  { id: 'aistudio-web', name: 'Google AI Studio', family: 'google', url: 'https://aistudio.google.com/welcome', layer: 'opaque-web', layerLabel: '跨域受限', method: 'HEAD', mode: 'no-cors' },
];

/** @type {string[]} */
const DEFAULT_PRESETS = [];

/** @type {SpeedRecord[]} */
let history = [];
/** @type {Baseline | null} */
let baseline = null;
/** @type {AbortController | null} */
let active = null;
/** @type {'speed'|'ai'|'suite'|null} */
let activeKind = null;
/** @type {SpeedRecord | null} */
let latestRecord = null;
/** @type {any} */
let latestAiSummary = null;
let transferred = 0;
/** @type {number[]} */
let graph = [];
let persistence = true;
/** @type {SpeedRecord[]} */
let unsavedRecords = [];
/** @type {Uint8Array<ArrayBuffer> | null} */
let uploadPool = null;
/** @type {{ reference: string, candidate: string } | null} */
let pinnedPair = null;
/** @type {Domestic|null} */
let domestic = null;
let paired = false;
let privacyMaskOn = !!$('privacy-mask').checked;
/** @type {AiCheckRecord[]} */
let aiHistory = [];
/** @type {string[]} */
let nodePresets = [...DEFAULT_PRESETS];
/** @type {Set<string>} */
let selectedTargetIds = new Set(['claude-web','anthropic-api','gemini-web']);
try {
  const saved = JSON.parse(localStorage.getItem('network-targets-v3') || '[]');
  const ids = AI_TARGETS.map(t=>t.id).filter(id=>Array.isArray(saved) && saved.includes(id));
  if(ids.length) selectedTargetIds = new Set(ids);
} catch { /* Local preferences are optional. */ }
/** @type {Set<RTCPeerConnection>} */
const openPeers = new Set();

// Visibility / background throttle tracker
let bgWatchActive = false;
let bgHiddenCount = 0;
let bgHiddenMs = 0;
let bgHiddenSince = 0;

function resetBgWatch() {
  bgWatchActive = true;
  bgHiddenCount = 0;
  bgHiddenMs = 0;
  bgHiddenSince = typeof document.visibilityState === 'string' && document.visibilityState === 'hidden' ? performance.now() : 0;
  if (bgHiddenSince) bgHiddenCount = 1;
}

function stopBgWatch() {
  if (bgHiddenSince) {
    bgHiddenMs += Math.max(0, performance.now() - bgHiddenSince);
    bgHiddenSince = 0;
  }
  const result = { disturbed: bgHiddenCount > 0 || bgHiddenMs > 300, count: bgHiddenCount, hiddenMs: Math.round(bgHiddenMs) };
  bgWatchActive = false;
  return result;
}

if (typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', () => {
    if (!bgWatchActive) return;
    if (document.visibilityState === 'hidden') {
      bgHiddenCount++;
      bgHiddenSince = performance.now();
    } else if (bgHiddenSince) {
      bgHiddenMs += Math.max(0, performance.now() - bgHiddenSince);
      bgHiddenSince = 0;
    }
  });
}
