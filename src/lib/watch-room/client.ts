import { RoomRequest, RoomResponse } from './types';

const REQUEST_TIMEOUT_MS = 6_000;

/**
 * 匿名登录模式下的稳定身份标识。
 *
 * 站点开启匿名访问（未配置 PASSWORD）时，服务端拿不到 username，持久房间的
 * 归属（owner）与「我的观影室」等管理能力就会失效。这里为每个浏览器生成一个
 * 稳定 UUID 存进 localStorage，随每次房间请求一起上报，服务端据此识别匿名
 * 用户的房间归属，让匿名用户也能创建 / 加入 / 管理持久观影室。
 */
const ANON_KEY = 'moontv:watchroom:anonId';

export function anonId(): string {
  if (typeof window === 'undefined') return '';
  try {
    let id = window.localStorage.getItem(ANON_KEY);
    if (!id) {
      id =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `anon_${Date.now().toString(36)}_${Math.random()
              .toString(36)
              .slice(2, 10)}`;
      window.localStorage.setItem(ANON_KEY, id);
    }
    return id;
  } catch {
    // 隐私模式等无法写 localStorage 的场景下退回空串，退化为纯游客
    return '';
  }
}

/**
 * 成员 id 按标签页缓存在 sessionStorage。
 *
 * 抽到共享模块是为了让「观影室页面点播放此房间」和「播放页面板」读写同一把
 * key：前者通过 enterOwned 拿到服务端确认的 memberId 后必须先落盘，否则跳转
 * 到播放页时 URL 入房会带着空 / 旧 id，触发不必要的房主重接管。
 */
const memberKey = (roomId: string) => `moontv:watchroom:member:${roomId}`;

export function cachedMemberId(roomId: string): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.sessionStorage.getItem(memberKey(roomId)) || '';
  } catch {
    return '';
  }
}

export function cacheMemberId(roomId: string, memberId: string): void {
  if (typeof window === 'undefined' || !memberId) return;
  try {
    window.sessionStorage.setItem(memberKey(roomId), memberId);
  } catch {
    /* 隐私模式下忽略 */
  }
}

export function clearCachedMemberId(roomId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(memberKey(roomId));
  } catch {
    /* ignore */
  }
}

/**
 * 观影室唯一请求入口。统一走 POST + no-store，避免被 PWA Service Worker
 * 或 CDN 缓存成旧状态。
 */
export async function roomRequest(
  payload: RoomRequest | Record<string, unknown>
): Promise<RoomResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  // 匿名模式兜底：无登录态时把稳定的匿名 id 一并上报，让服务端能据此
  // 归属房间。有登录态（服务端能读到 username）时这个字段会被忽略。
  const body: Record<string, unknown> = { ...(payload as object) };
  const id = anonId();
  if (id && !('anonId' in body)) body.anonId = id;

  try {
    const res = await fetch('/api/watch-room', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      credentials: 'same-origin',
      signal: controller.signal,
    });

    let data: RoomResponse | null = null;
    try {
      data = (await res.json()) as RoomResponse;
    } catch {
      // middleware 返回的是纯文本 Unauthorized
      return {
        ok: false,
        error:
          res.status === 401
            ? '登录状态已失效，请重新登录'
            : `请求失败 (${res.status})`,
      };
    }

    if (!res.ok && !data?.ok) {
      return { ok: false, error: data?.error || `请求失败 (${res.status})` };
    }
    return data;
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      error: aborted ? '请求超时，正在重试' : '网络连接异常',
    };
  } finally {
    clearTimeout(timer);
  }
}
