/**
 * Copyright (c) 2026 Team Lumino
 * Licensed under the Creative Commons Attribution-NonCommercial 4.0 International License (CC BY-NC 4.0)
 * For details, see the LICENSE file in the root of this repository or visit:
 * https://creativecommons.org/licenses/by-nc/4.0/
 */

import axios from 'axios';
import * as querystring from 'querystring';

export interface ExtractorResult {
  directUrl: string;
  metadata?: {
    type: 'serial' | 'movie';
    seasons: { value: string; title: string; selected: boolean }[];
    episodes: { value: string; title: string; selected: boolean; id: string; hash: string }[];
    translations: { value: string; title: string; selected: boolean }[];
    qualities?: { [key: string]: string };
  };
}

export interface YummyAnimePlayer {
  id: string;
  provider: string;
  title: string;
  params: string;
  supported: boolean;
}

// Decodes HTML entities in parameter strings (e.g., &amp; -> &)
function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function stripHtmlTags(str: string): string {
  return decodeHtmlEntities(str.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function getYummyAnimeProvider(params: string): string {
  const lower = params.toLowerCase();
  const mod = /(?:^|&)mod=([^&]+)/i.exec(params)?.[1] || '';

  if (lower.includes('kodik')) return 'kodik';
  if (lower.includes('alloha')) return 'alloha';
  if (lower.includes('aniboom')) return 'aniboom';
  if (lower.includes('collaps')) return 'collaps';
  if (lower.includes('sibnet')) return 'sibnet';
  if (lower.includes('video') || lower.includes('iframe')) return mod || 'player';

  return mod || 'player';
}

function formatProviderTitle(provider: string): string {
  const names: Record<string, string> = {
    kodik: 'Kodik',
    alloha: 'Alloha',
    aniboom: 'AniBoom',
    collaps: 'Collaps',
    sibnet: 'Sibnet',
    player: 'Player'
  };
  return names[provider.toLowerCase()] || provider.charAt(0).toUpperCase() + provider.slice(1);
}

function isSupportedYummyAnimeProvider(provider: string): boolean {
  return provider.toLowerCase() === 'kodik';
}

function normalizeYummyAnimeEmbedData(data: string): string {
  let embedUrl = data.trim();
  const iframeMatch = /<iframe\b[^>]*\bsrc=["']([^"']+)["']/i.exec(embedUrl);
  if (iframeMatch) {
    embedUrl = iframeMatch[1];
  }

  embedUrl = decodeHtmlEntities(embedUrl);
  if (embedUrl.startsWith('//')) {
    embedUrl = `https:${embedUrl}`;
  }

  return embedUrl;
}

function extractYummyAnimePlayersFromHtml(html: string): YummyAnimePlayer[] {
  const players: YummyAnimePlayer[] = [];
  const seen = new Set<string>();

  const addPlayer = (rawParams: string, surroundingHtml = '') => {
    const params = decodeHtmlEntities(rawParams);
    if (!params || seen.has(params)) return;

    const provider = getYummyAnimeProvider(params);
    const labelMatch = /data-(?:title|name|label)=["']([^"']+)["']/i.exec(surroundingHtml);
    const tabText = stripHtmlTags(surroundingHtml);
    const title = labelMatch?.[1]
      ? stripHtmlTags(labelMatch[1])
      : (tabText && tabText.length <= 60 ? tabText : formatProviderTitle(provider));

    seen.add(params);
    players.push({
      id: Buffer.from(params).toString('base64url'),
      provider,
      title: title || formatProviderTitle(provider),
      params,
      supported: isSupportedYummyAnimeProvider(provider)
    });
  };

  const xfPlayerRegex = /<div\b([^>]*class=["'][^"']*xfplayer[^"']*["'][^>]*)>/gi;
  let xfMatch;
  while ((xfMatch = xfPlayerRegex.exec(html)) !== null) {
    const attrs = xfMatch[1];
    const paramsMatch = /data-params=["']([^"']+)["']/i.exec(attrs);
    if (paramsMatch) addPlayer(paramsMatch[1], attrs);
  }

  const dataParamsRegex = /data-params=["']([^"']+)["']/gi;
  let paramsMatch;
  while ((paramsMatch = dataParamsRegex.exec(html)) !== null) {
    addPlayer(paramsMatch[1]);
  }

  return players.filter(player => player.supported);
}

async function fetchYummyAnimeHtml(url: string): Promise<string> {
  const pageResponse = await axios.get(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    }
  });

  return pageResponse.data;
}

export async function getYummyAnimePlayers(url: string): Promise<YummyAnimePlayer[]> {
  const parsed = new URL(url);
  if (!parsed.hostname.includes('yummyanime.tv') && !parsed.hostname.includes('yummyanime')) {
    return [];
  }

  const html = await fetchYummyAnimeHtml(url);
  return extractYummyAnimePlayersFromHtml(html);
}

export async function resolveYummyAnimeEmbed(url: string, playerId?: string): Promise<{ embedUrl: string; player: YummyAnimePlayer }> {
  const players = await getYummyAnimePlayers(url);
  if (players.length === 0) {
    throw new Error('Site yummyanime.tv is not natively supported by custom extractors.');
  }

  let selectedPlayer = players.find(player => player.id === playerId);
  if (!selectedPlayer) {
    selectedPlayer = players.find(player => player.provider.toLowerCase() === 'kodik') || players[0];
  }

  console.log(`[extractor]: Selected YummyAnime player: ${selectedPlayer.title} (${selectedPlayer.provider})`);
  console.log(`[extractor]: Extracted YummyAnime player parameters: ${selectedPlayer.params}`);

  const controllerUrl = `https://yummyanime.tv/engine/ajax/controller.php?${selectedPlayer.params}`;
  const controllerResponse = await axios.get(controllerUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Referer': url,
      'X-Requested-With': 'XMLHttpRequest'
    }
  });

  if (!controllerResponse.data || !controllerResponse.data.success || !controllerResponse.data.data) {
    throw new Error(`YummyAnime controller failed to return player embed code: ${JSON.stringify(controllerResponse.data)}`);
  }

  const embedUrl = normalizeYummyAnimeEmbedData(String(controllerResponse.data.data));

  console.log(`[extractor]: Resolved embed player URL: ${embedUrl}`);
  return { embedUrl, player: selectedPlayer };
}

// Decrypts Kodik stream URL using ROT-18 Caesar cipher + Base64
function decryptKodikSrc(src: string): string {
  if (src.includes('//')) {
    return src;
  }

  // Shift alphabetical characters by +18
  const shifted = src.replace(/[a-zA-Z]/g, (char) => {
    const code = char.charCodeAt(0);
    const isUpper = char <= 'Z';
    const limit = isUpper ? 90 : 122;
    const shiftedCode = code + 18;
    return String.fromCharCode(limit >= shiftedCode ? shiftedCode : shiftedCode - 26);
  });

  // Base64 decode
  try {
    return Buffer.from(shifted, 'base64').toString('utf8');
  } catch (err) {
    console.error('[extractor]: Base64 decode failed for shifted string:', shifted);
    return '';
  }
}

// Extracts variables from scripts in Kodik player HTML page
function extractJsVariable(key: string, html: string): string {
  const regex = new RegExp(`var\\s+${key}\\s*=\\s*["']?([^"';\\s]+)["']?`, 'i');
  const match = regex.exec(html);
  return match ? match[1] : '';
}

function extractVInfoVariable(key: string, html: string): string {
  const regex = new RegExp(`vInfo\\.${key}\\s*=\\s*["']([^"']+)["']`, 'i');
  const match = regex.exec(html);
  return match ? match[1] : '';
}

// Helper to parse HTML option attributes
function parseOptionAttributes(optionHtml: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const attrRegex = /([\w-]+)\s*=\s*["']([^"']*)["']/g;
  let match;
  while ((match = attrRegex.exec(optionHtml)) !== null) {
    attributes[match[1]] = match[2];
  }
  if (optionHtml.includes('selected')) {
    attributes['selected'] = 'true';
  }
  return attributes;
}

// Parses HTML select elements to compile list of seasons, episodes, and translations
function extractKodikMetadata(html: string) {
  const seasons: any[] = [];
  const episodes: any[] = [];
  const translations: any[] = [];

  // Also extract full select tags (with their wrapper attributes) so we can classify by class
  const selectRegex = /<select\b([^>]*)>([\s\S]*?)<\/select>/gi;
  let selectMatch;
  while ((selectMatch = selectRegex.exec(html)) !== null) {
    const selectAttrs = selectMatch[1];
    const selectContent = selectMatch[2];

    const optionRegex = /<option\b([^>]*)>([\s\S]*?)<\/option>/gi;
    let optionMatch;
    const options: any[] = [];

    while ((optionMatch = optionRegex.exec(selectContent)) !== null) {
      const attrs = parseOptionAttributes(optionMatch[1]);
      const title = optionMatch[2].trim();
      const value = attrs['value'] || '';
      const selected = attrs['selected'] === 'true' || optionMatch[1].includes('selected');
      options.push({ attrs, title, value, selected });
    }

    if (options.length === 0) continue;

    // Classify by select's wrapper class or by option attributes
    const isSeasonSelect = selectAttrs.includes('serial-seasons') ||
      options.some(o => o.attrs['data-serial-id'] || o.attrs['data-serial-hash']);

    const isEpisodeSelect = selectAttrs.includes('serial-series') ||
      options.some(o => o.attrs['data-id'] && o.attrs['data-hash'] && !o.attrs['data-translation-type']);

    const isTranslationSelect = selectAttrs.includes('serial-translations') || selectAttrs.includes('translation') ||
      options.some(o => o.attrs['data-translation-type'] || o.attrs['data-media-id']);

    if (isSeasonSelect) {
      for (const o of options) {
        seasons.push({ value: o.value, title: o.title, selected: o.selected });
      }
    } else if (isEpisodeSelect) {
      for (const o of options) {
        episodes.push({
          value: o.value,
          title: o.title,
          selected: o.selected,
          id: o.attrs['data-id'] || '',
          hash: o.attrs['data-hash'] || ''
        });
      }
    } else if (isTranslationSelect) {
      for (const o of options) {
        // For movie translations, the media id/hash for switching is data-media-id / data-media-hash
        translations.push({
          value: o.value,
          title: o.title,
          selected: o.selected,
          mediaId: o.attrs['data-media-id'] || '',
          mediaHash: o.attrs['data-media-hash'] || ''
        });
      }
    }
  }

  // Fallback for translations: if empty, populate with currently loaded translation from scripts
  if (translations.length === 0) {
    const activeTranslationId = extractJsVariable('translationId', html);
    const activeTranslationTitle = extractJsVariable('translationTitle', html);
    if (activeTranslationId && activeTranslationTitle) {
      translations.push({
        value: activeTranslationId,
        title: activeTranslationTitle,
        selected: true
      });
    }
  }

  return {
    type: (episodes.length > 0 ? 'serial' : 'movie') as 'serial' | 'movie',
    seasons,
    episodes,
    translations
  };
}

export async function extractKodikStream(
  kodikUrl: string, 
  refererUrl: string = 'https://yummyanime.tv/',
  overrideId?: string,
  overrideHash?: string,
  translationId?: string,
  season?: string,
  episode?: string
): Promise<ExtractorResult> {
  let targetUrl = kodikUrl;
  const isSerial = kodikUrl.includes('/serial/');

  console.log(`[extractor][DEBUG] extractKodikStream params: isSerial=${isSerial}, overrideId=${overrideId}, overrideHash=${overrideHash ? overrideHash.slice(0,8)+'...' : 'none'}, translationId=${translationId}, season=${season}, episode=${episode}`);

  if (overrideId && overrideHash) {
    const parsedKodik = new URL(kodikUrl);
    const quality = parsedKodik.pathname.split('/').pop() || '720p';

    if (!isSerial) {
      // MOVIE: rebuild the video URL with the translation's media id/hash
      targetUrl = `https://${parsedKodik.host}/video/${overrideId}/${overrideHash}/${quality}`;
      console.log(`[extractor]: Rebuilding Kodik movie URL for translation: ${targetUrl}`);
      overrideId = undefined;
      overrideHash = undefined;
    } else if (episode) {
      // SERIAL TRANSLATION SWITCH: overrideId/overrideHash are the SERIAL-LEVEL IDs
      // for the new translation (data-media-id / data-media-hash from the translation <select>).
      targetUrl = `https://${parsedKodik.host}/serial/${overrideId}/${overrideHash}/${quality}`;
      console.log(`[extractor]: Rebuilding serial URL for translation switch: ${targetUrl}`);
      overrideId = undefined;
      overrideHash = undefined;
    } else {
      // SERIAL EPISODE SWITCH: episode-level data-id/data-hash → direct to /ftor payload.
      console.log(`[extractor]: Serial episode switch: id=${overrideId}, hash=${overrideHash} — injecting into /ftor payload`);
    }
  }

  if (translationId || season) {
    try {
      const urlObj = new URL(targetUrl);
      if (translationId) urlObj.searchParams.set('translation', translationId);
      if (season) urlObj.searchParams.set('season', season);
      targetUrl = urlObj.toString();
    } catch (err) {
      console.warn('[extractor]: Failed to parse kodikUrl to append query params:', err);
    }
  }

  console.log(`[extractor]: Fetching Kodik player page: ${targetUrl}`);
  
  const parsedUrl = new URL(targetUrl);
  const kodikHost = parsedUrl.host;
  
  const pageResponse = await axios.get(targetUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Referer': 'https://kodikplayer.com/'
    }
  });

  const html = pageResponse.data;

  // Extract variables needed for the /ftor request
  const domain = extractJsVariable('domain', html);
  const d_sign = extractJsVariable('d_sign', html);
  const pd = extractJsVariable('pd', html);
  const pd_sign = extractJsVariable('pd_sign', html);
  const ref = extractJsVariable('ref', html);
  const ref_sign = extractJsVariable('ref_sign', html);
  
  const type = extractVInfoVariable('type', html);
  
  // Start with vInfo defaults from the page (first/default episode of the current translation)
  let hash = extractVInfoVariable('hash', html);
  let id = extractVInfoVariable('id', html);

  // If overrideId/overrideHash are set (serial episode switch), use them directly in payload
  if (overrideId && overrideHash) {
    id = overrideId;
    hash = overrideHash;
    console.log(`[extractor]: Using episode override id=${id}, hash=${hash} in /ftor payload`);
  }
  // If a specific episode number is requested (e.g. during translation switch),
  // find its id/hash from the episode dropdown (which belongs to the NEW translation)
  else if (episode) {
    const pageMetadata = extractKodikMetadata(html);
    console.log(`[extractor][DEBUG] Episode lookup: target=${episode}, found ${pageMetadata.episodes.length} episodes, translations=${pageMetadata.translations.length}`);
    console.log(`[extractor][DEBUG] Translations on page:`, JSON.stringify(pageMetadata.translations.map((t: any) => ({ value: t.value, title: t.title, mediaId: t.mediaId, mediaHash: t.mediaHash ? t.mediaHash.slice(0,8)+'...' : '' }))));
    const targetEp = pageMetadata.episodes.find((ep: any) => ep.value === episode);
    if (targetEp && targetEp.id && targetEp.hash) {
      console.log(`[extractor]: Found episode ${episode} in translation: id=${targetEp.id}, hash=${targetEp.hash}`);
      id = targetEp.id;
      hash = targetEp.hash;
    } else {
      console.warn(`[extractor]: Episode ${episode} not found in parsed episode list (found episodes: ${pageMetadata.episodes.map((e:any)=>e.value).join(',')}), using default vInfo`);
    }
  }

  if (!hash || !id) {
    throw new Error('Could not find video hash or id in Kodik player configuration.');
  }

  // Construct payload matching the player's ajax POST payload
  const payload = {
    d: domain,
    d_sign,
    pd,
    pd_sign,
    ref,
    ref_sign,
    bad_user: 'true',
    cdn_is_working: 'true',
    type,
    hash,
    id
  };

  const ftorUrl = `https://${kodikHost}/ftor`;
  console.log(`[extractor]: Sending signature parameters to Kodik balancer: ${ftorUrl} (id: ${id}, hash: ${hash})`);

  const ftorResponse = await axios.post(ftorUrl, querystring.stringify(payload), {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Referer': kodikUrl,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest'
    }
  });

  const links = ftorResponse.data.links;
  if (!links) {
    throw new Error('Kodik balancer response did not return any media links. Page may be blocked or parameters stale.');
  }

  // Pick highest quality stream available (720 -> 480 -> 360)
  const qualities = ['720', '480', '360'];
  let encryptedSrc = '';

  for (const q of qualities) {
    if (links[q] && links[q].length > 0) {
      encryptedSrc = links[q][0].src;
      console.log(`[extractor]: Selected stream quality: ${q}p`);
      break;
    }
  }

  // If no common quality was found, pick the first available link in the structure
  if (!encryptedSrc) {
    const availableQualities = Object.keys(links);
    if (availableQualities.length > 0 && links[availableQualities[0]].length > 0) {
      encryptedSrc = links[availableQualities[0]][0].src;
      console.log(`[extractor]: Selected stream quality fallback: ${availableQualities[0]}p`);
    }
  }

  if (!encryptedSrc) {
    throw new Error('No links found in Kodik balancer stream response.');
  }

  // Decrypt URL using our rot18 + base64 algorithm
  let decryptedUrl = decryptKodikSrc(encryptedSrc);
  if (decryptedUrl.startsWith('//')) {
    decryptedUrl = `https:${decryptedUrl}`;
  }

  console.log(`[extractor]: Decrypted video stream URL: ${decryptedUrl}`);
  
  // Extract serial selection metadata
  const metadata = extractKodikMetadata(html);

  // Decrypt all available qualities for frontend local switching
  const resolvedQualities: { [key: string]: string } = {};
  if (links) {
    for (const q of Object.keys(links)) {
      if (links[q] && links[q].length > 0) {
        let decUrl = decryptKodikSrc(links[q][0].src);
        if (decUrl.startsWith('//')) {
          decUrl = `https:${decUrl}`;
        }
        resolvedQualities[q] = decUrl;
      }
    }
  }

  if (metadata) {
    (metadata as any).qualities = resolvedQualities;
  }

  // Align selected episode and translation in returned metadata based on what was actually requested/played
  if (metadata) {
    // 1. Align episodes
    if (metadata.episodes && metadata.episodes.length > 0) {
      let matched = false;
      for (const ep of metadata.episodes) {
        if (ep.id === id && ep.hash === hash) {
          ep.selected = true;
          matched = true;
        } else {
          ep.selected = false;
        }
      }
      // Fallback: if no exact ID match but we have an episode number, match by value
      if (!matched && episode) {
        for (const ep of metadata.episodes) {
          if (ep.value === episode) {
            ep.selected = true;
            matched = true;
          } else {
            ep.selected = false;
          }
        }
      }
      // If still not matched, make sure only one is selected (default to the first one)
      if (!matched) {
        const selectedCount = metadata.episodes.filter(e => e.selected).length;
        if (selectedCount !== 1) {
          metadata.episodes.forEach((e, idx) => { e.selected = (idx === 0); });
        }
      }
    }

    // 2. Align translations
    if (metadata.translations && metadata.translations.length > 0) {
      let matched = false;

      // Extract ID from targetUrl path: e.g. /serial/29650/ or /video/29650/
      const pathParts = targetUrl.split('?')[0].split('/');
      const serialIndex = pathParts.findIndex(p => p === 'serial' || p === 'video');
      const urlId = serialIndex !== -1 && pathParts[serialIndex + 1];

      if (urlId) {
        for (const t of metadata.translations) {
          if (t.mediaId === urlId) {
            t.selected = true;
            matched = true;
          } else {
            t.selected = false;
          }
        }
      }

      // If not matched, try matching by translationId query parameter
      if (!matched && translationId) {
        for (const t of metadata.translations) {
          if (t.value === translationId) {
            t.selected = true;
            matched = true;
          } else {
            t.selected = false;
          }
        }
      }

      // If still not matched, preserve whatever was already selected or fallback to the first
      if (!matched) {
        const selectedCount = metadata.translations.filter(t => t.selected).length;
        if (selectedCount !== 1) {
          metadata.translations.forEach((t, idx) => { t.selected = (idx === 0); });
        }
      }
    }

    // 3. Align seasons
    if (metadata.seasons && metadata.seasons.length > 0) {
      if (season) {
        for (const s of metadata.seasons) {
          s.selected = (s.value === season);
        }
      } else {
        const selectedCount = metadata.seasons.filter(s => s.selected).length;
        if (selectedCount !== 1) {
          metadata.seasons.forEach((s, idx) => { s.selected = (idx === 0); });
        }
      }
    }
  }

  return {
    directUrl: decryptedUrl,
    metadata
  };
}

// General site router / extractor entry point
export async function extractVideoUrl(
  url: string,
  overrideId?: string,
  overrideHash?: string,
  translationId?: string,
  season?: string,
  episode?: string,
  playerId?: string
): Promise<ExtractorResult> {
  const parsed = new URL(url);
  
  // 1. Support YummyAnime pages
  if (parsed.hostname.includes('yummyanime.tv') || parsed.hostname.includes('yummyanime')) {
    console.log(`[extractor]: Processing YummyAnime URL: ${url}`);

    {
      const { embedUrl, player } = await resolveYummyAnimeEmbed(url, playerId);
      const embedParsed = new URL(embedUrl);
      if (embedParsed.hostname.includes('kodik') || embedParsed.hostname.includes('kodikplayer')) {
        const result = await extractKodikStream(embedUrl, url, overrideId, overrideHash, translationId, season, episode);
        result.metadata = {
          ...(result.metadata || { type: 'movie', seasons: [], episodes: [], translations: [] }),
          selectedPlayerId: player.id,
          selectedPlayerProvider: player.provider,
          selectedPlayerTitle: player.title
        } as any;
        return result;
      }

      console.log(`[extractor]: YummyAnime player ${player.provider} resolved to ${embedParsed.hostname}; falling back to yt-dlp.`);
      throw new Error(`Site ${parsed.hostname} is not natively supported by custom extractors.`);
    }
    
    // Fetch yummyanime page
    const pageResponse = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      }
    });

    const html = pageResponse.data;

    // Priority 1: look for a block with mod=kodik-player explicitly
    // (pages may have multiple player tabs: Alloha, Kodik, etc.)
    const kodikBlockRegex = /data-params=["']([^"']*kodik-player[^"']*)["']/i;
    const kodikBlockMatch = kodikBlockRegex.exec(html);

    let rawParams = '';
    if (kodikBlockMatch) {
      rawParams = kodikBlockMatch![1];
      console.log(`[extractor]: Found kodik-player block specifically.`);
    } else {
      // Priority 2: any xfplayer block (legacy fallback for single-player pages)
      const xfPlayerRegex = /class=["'][^"']*xfplayer[^"']*["']\s+data-params=["']([^"']+)["']/i;
      const xfMatch = xfPlayerRegex.exec(html);
      if (xfMatch) {
        rawParams = xfMatch![1];
      } else {
        // Priority 3: any data-params with xfp/kodik-player keyword
        const anyParamsRegex = /data-params=["']([^"']*(?:kodik-player|xfp)[^"']*)["']/i;
        const anyMatch = anyParamsRegex.exec(html);
        if (!anyMatch) {
          throw new Error('Site yummyanime.tv is not natively supported by custom extractors.');
        }
        rawParams = anyMatch![1];
      }
    }

    const decodedParams = decodeHtmlEntities(rawParams);
    console.log(`[extractor]: Extracted YummyAnime player parameters: ${decodedParams}`);

    // Request direct Kodik link from YummyAnime controller.php
    const controllerUrl = `https://yummyanime.tv/engine/ajax/controller.php?${decodedParams}`;
    const controllerResponse = await axios.get(controllerUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Referer': url,
        'X-Requested-With': 'XMLHttpRequest'
      }
    });

    if (!controllerResponse.data || !controllerResponse.data.success || !controllerResponse.data.data) {
      throw new Error(`YummyAnime controller failed to return player embed code: ${JSON.stringify(controllerResponse.data)}`);
    }

    const embedUrl = controllerResponse.data.data;
    console.log(`[extractor]: Resolved embed player URL: ${embedUrl}`);

    // Only delegate to Kodik scraper if the resolved URL is actually a Kodik embed
    const embedParsed = new URL(embedUrl);
    if (embedParsed.hostname.includes('kodik') || embedParsed.hostname.includes('kodikplayer')) {
      return extractKodikStream(embedUrl, url, overrideId, overrideHash, translationId, season, episode);
    }

    // Non-Kodik embeds (Alloha, etc.) — fall back to yt-dlp
    console.log(`[extractor]: Embed is not Kodik (${embedParsed.hostname}), falling back to yt-dlp.`);
    throw new Error(`Site ${parsed.hostname} is not natively supported by custom extractors.`);
  }

  // 2. Support AnimeGO pages
  if (parsed.hostname.includes('animego.me') || parsed.hostname.includes('animego.org')) {
    console.log(`[extractor]: Processing AnimeGO URL: ${url}`);
    
    const pageResponse = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      }
    });
    
    const html = pageResponse.data;
    const playerMatch = /data-ajax-url="\/player\/(\d+)"/i.exec(html);
    if (!playerMatch) {
      throw new Error('Player ID not found on AnimeGO page');
    }
    const playerId = playerMatch[1];
    
    const playerAjaxUrl = `https://${parsed.hostname}/player/${playerId}`;
    const playerResponse = await axios.get(playerAjaxUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Referer': url,
        'X-Requested-With': 'XMLHttpRequest'
      }
    });

    const playerHtml = playerResponse.data?.data?.content;
    if (!playerHtml) {
      throw new Error('Failed to load player content from AnimeGO AJAX');
    }

    const buttons: { playerUrl: string; provider: string; translation: string }[] = [];
    const btnRegex = /<button\b([^>]*)>/gi;
    let match;
    while ((match = btnRegex.exec(playerHtml)) !== null) {
      const attrsStr = match[1];
      const playerUrlMatch = /data-player=["']([^"']+)["']/i.exec(attrsStr);
      const providerTitleMatch = /data-provider-title=["']([^"']+)["']/i.exec(attrsStr);
      const translationTitleMatch = /data-translation-title=["']([^"']+)["']/i.exec(attrsStr);
      
      if (playerUrlMatch && providerTitleMatch) {
        buttons.push({
          playerUrl: playerUrlMatch[1],
          provider: providerTitleMatch[1],
          translation: translationTitleMatch ? translationTitleMatch[1] : ''
        });
      }
    }

    const kodikButtons = buttons.filter(b => b.provider.toLowerCase() === 'kodik');
    if (kodikButtons.length === 0) {
      throw new Error('No Kodik players found on the AnimeGO page');
    }

    let selectedBtn = kodikButtons[0];
    if (translationId) {
      const matchedBtn = kodikButtons.find(b => b.translation === translationId || b.playerUrl.includes(`translation=${translationId}`));
      if (matchedBtn) {
        selectedBtn = matchedBtn;
      }
    }

    let embedUrl = selectedBtn.playerUrl;
    if (embedUrl.startsWith('//')) {
      embedUrl = `https:${embedUrl}`;
    }
    
    console.log(`[extractor]: Resolved AnimeGO Kodik player URL: ${embedUrl}`);
    return extractKodikStream(embedUrl, url, overrideId, overrideHash, translationId, season, episode);
  }

  // 3. Support direct Kodik / KodikPlayer embeds
  if (parsed.hostname.includes('kodik') || parsed.hostname.includes('kodi')) {
    return extractKodikStream(url, 'https://kodikplayer.com/', overrideId, overrideHash, translationId, season, episode);
  }

  // If unsupported site, return empty or throw so it falls back to standard yt-dlp
  throw new Error(`Site ${parsed.hostname} is not natively supported by custom extractors.`);
}
