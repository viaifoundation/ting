#!/usr/bin/env node
/**
 * Upload Ting Bible Audio files (.mp3) to shema.viaifoundation.org (WordPress REST API)
 * Automatically categorizes, tags, and creates audio posts.
 * Filters OUT video files (.mp4).
 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const WP_SITE = (process.env.SHEMA_WP_SITE || "https://shema.viaifoundation.org").replace(/\/+$/, "");
const WP_URL = `${WP_SITE}/wp-json/wp/v2`;
const AUTH_HEADER = require('./wp_auth').getWordPressAuthHeader();

const REPO_ROOT = path.resolve(__dirname, '..');
const AUDIO_DIR = path.join(REPO_ROOT, 'audio');

// Category Mapping (slug -> ID)
const CATEGORY_MAP = {
    'chronological-1year': 2,
    'chronological-6month': 3,
    'wisdom-praise-6month': 4,
    'psalms-proverbs-372': 5,
    'wisdom-praise-30days': 6,
    'qt-daily': 7,
    'nt-40days': 21
};

// Tag Mapping (slug -> ID)
const TAG_MAP = {
    'rotate-voices': 8,
    'male-female-voices': 9,
    'cuv': 10,
    'everest-audio': 11,
    'bgm': 12,
    'psalms': 13,
    'proverbs': 14
};

function determineCategoryAndTags(relPath, fileName) {
    let catId = CATEGORY_MAP['qt-daily'];
    let tags = [TAG_MAP['cuv'], TAG_MAP['everest-audio']];

    if (relPath.includes('chronological-1year')) {
        catId = CATEGORY_MAP['chronological-1year'];
        tags.push(TAG_MAP['rotate-voices']);
    } else if (relPath.includes('psalms-proverbs-youversion-372-male-female')) {
        catId = CATEGORY_MAP['psalms-proverbs-372'];
        tags.push(TAG_MAP['male-female-voices'], TAG_MAP['psalms'], TAG_MAP['proverbs']);
    } else if (relPath.includes('psalms-proverbs-youversion-372-rotate')) {
        catId = CATEGORY_MAP['psalms-proverbs-372'];
        tags.push(TAG_MAP['rotate-voices'], TAG_MAP['psalms'], TAG_MAP['proverbs']);
    } else if (relPath.includes('wisdom-praise-30days')) {
        catId = CATEGORY_MAP['wisdom-praise-30days'];
        tags.push(TAG_MAP['psalms'], TAG_MAP['proverbs']);
    } else if (fileName.includes('半年歷史時序')) {
        catId = CATEGORY_MAP['chronological-6month'];
    } else if (fileName.includes('半年智慧讚美')) {
        catId = CATEGORY_MAP['wisdom-praise-6month'];
        tags.push(TAG_MAP['psalms'], TAG_MAP['proverbs']);
    } else if (fileName.includes('40天新約挑戰') || fileName.includes('40天新约挑战') || relPath.includes('nt-40days')) {
        catId = CATEGORY_MAP['nt-40days'];
    }

    return { catId, tags: Array.from(new Set(tags)) };
}

function cleanTitle(fileName) {
    let name = path.basename(fileName, path.extname(fileName));
    name = name.replace(/^psalms-proverbs-youversion-372-/, '');
    name = name.replace(/^wisdom-praise-30days-/, '');
    return name;
}

function buildPostContent(filePath, title, audioUrl, mediaId = null) {
    const txtPath = filePath.replace(/\.mp3$/i, '.txt');
    let bibleHtml = '';

    if (fs.existsSync(txtPath)) {
        const txtRaw = fs.readFileSync(txtPath, 'utf8').trim();
        const lines = txtRaw.split('\n');
        bibleHtml = lines.map(line => {
            const trimmed = line.trim();
            if (!trimmed) return '';
            if (trimmed.startsWith('內容取自') || trimmed.startsWith('聖經語音') || trimmed.startsWith('閱讀聆聽')) {
                return `<p><em>${trimmed}</em></p>`;
            }
            if (trimmed.match(/^(?:[\u4e00-\u9fa5\w\s]+)\s+第\d+章$/)) {
                return `<h3>${trimmed}</h3>`;
            }
            return `<p>${trimmed}</p>`;
        }).filter(Boolean).join('\n');
    } else {
        bibleHtml = `
<p><strong>朗讀計劃：</strong> ${title}</p>
<p><em>內容取自 YouVersion「今日經文」與「讀經計劃」。</em></p>
<p><em>聖經語音由 Everest (女聲) 與 閻大衛 (男聲) 老師提供。</em></p>
<p><em>閱讀聆聽，盡在唯愛智能基金會。VOTD 今日經文：https://votd.vi.fyi，Shema 讀經計劃：https://ting.vi.fyi</em></p>
        `.trim();
    }

    const audioBlock = mediaId
        ? `<!-- wp:audio {"id":${mediaId}} -->\n<figure class="wp-block-audio"><audio controls src="${audioUrl}"></audio></figure>\n<!-- /wp:audio -->`
        : `<!-- wp:audio -->\n<figure class="wp-block-audio"><audio controls src="${audioUrl}"></audio></figure>\n<!-- /wp:audio -->`;

    return `${audioBlock}\n\n<div class="bible-post-content">\n${bibleHtml}\n</div>`;
}

async function main() {
    console.log("=== Starting Ting Audio WordPress Uploader ===");
    console.log("Scanning directory:", AUDIO_DIR);

    // Collect all MP3 files (IGNORE .mp4 videos)
    const audioFiles = [];
    function scanDir(dir) {
        if (!fs.existsSync(dir)) return;
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                scanDir(fullPath);
            } else if (entry.isFile()) {
                const ext = path.extname(entry.name).toLowerCase();
                if (ext === '.mp3') { // Strictly ONLY MP3 audio
                    audioFiles.push(fullPath);
                }
            }
        }
    }
    scanDir(AUDIO_DIR);

    // CLI Filter Arguments: --plan <name>, --day <num>, --date <YYYY-MM-DD>, --latest, --last-days <N>, --limit <N>
    const planArgIdx = process.argv.indexOf('--plan');
    const dayArgIdx = process.argv.indexOf('--day');
    const dateArgIdx = process.argv.indexOf('--date');
    const daysArgIdx = process.argv.indexOf('--last-days');
    const limitArgIdx = process.argv.indexOf('--limit');
    const isLatest = process.argv.includes('--latest');

    let filteredFiles = audioFiles;

    // Filter by Plan/Folder name
    if (planArgIdx !== -1 && process.argv[planArgIdx + 1]) {
        const planKeyword = process.argv[planArgIdx + 1].toLowerCase();
        filteredFiles = filteredFiles.filter(f => f.toLowerCase().includes(planKeyword));
    }

    // Filter by Day number (e.g. 74 or day074)
    if (dayArgIdx !== -1 && process.argv[dayArgIdx + 1]) {
        const dayNum = process.argv[dayArgIdx + 1];
        const dayPatterns = [`第${dayNum}天`, `day${dayNum.padStart(3, '0')}`, `day${dayNum}`];
        filteredFiles = filteredFiles.filter(f => dayPatterns.some(p => path.basename(f).includes(p)));
    }

    // Filter by specific Date (YYYY-MM-DD)
    if (dateArgIdx !== -1 && process.argv[dateArgIdx + 1]) {
        const targetDateStr = process.argv[dateArgIdx + 1];
        filteredFiles = filteredFiles.filter(f => {
            const mtime = fs.statSync(f).mtime;
            const fileDateStr = mtime.toISOString().split('T')[0];
            return fileDateStr === targetDateStr;
        });
    }

    // Filter by Last Days
    if (daysArgIdx !== -1 && process.argv[daysArgIdx + 1]) {
        const days = parseInt(process.argv[daysArgIdx + 1], 10);
        const cutoff = Date.now() - (days * 24 * 60 * 60 * 1000);
        filteredFiles = filteredFiles.filter(f => fs.statSync(f).mtimeMs >= cutoff);
    }

    // Filter to Latest per folder if --latest is passed
    if (isLatest && filteredFiles.length > 0) {
        const latestByFolder = {};
        for (const f of filteredFiles) {
            const dir = path.dirname(f);
            const mtime = fs.statSync(f).mtimeMs;
            if (!latestByFolder[dir] || mtime > latestByFolder[dir].mtime) {
                latestByFolder[dir] = { file: f, mtime };
            }
        }
        filteredFiles = Object.values(latestByFolder).map(item => item.file);
    }

    let fileLimit = filteredFiles.length;
    if (limitArgIdx !== -1 && process.argv[limitArgIdx + 1]) {
        fileLimit = parseInt(process.argv[limitArgIdx + 1], 10);
    }
    const targetFiles = filteredFiles.slice(0, fileLimit);

    console.log(`Found ${audioFiles.length} total MP3 files. Filtered to ${targetFiles.length} file(s) to process.`);
    if (targetFiles.length === 0) {
        console.log("No matching MP3 files found for specified criteria.");
        return;
    }

    // Launch Chromium for WAF session handling
    const browser = await chromium.launch({
        headless: true,
        args: [
            '--disable-blink-features=AutomationControlled',
            '--window-size=1920,1080'
        ]
    });
    const context = await browser.newContext({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    });
    await context.addInitScript(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    });
    const page = await context.newPage();

    console.log(`Navigating to ${WP_SITE}/ to establish session...`);
    await page.goto(`${WP_SITE}/`, { waitUntil: "networkidle" });
    await page.waitForTimeout(3000);

    let successCount = 0;
    let skipCount = 0;

    for (const filePath of targetFiles) {
        const relPath = path.relative(AUDIO_DIR, filePath);
        const fileName = path.basename(filePath);
        const title = cleanTitle(fileName);
        const { catId, tags } = determineCategoryAndTags(relPath, fileName);

        const mtime = fs.statSync(filePath).mtime;
        const year = mtime.getFullYear();
        const month = String(mtime.getMonth() + 1).padStart(2, '0');
        const day = String(mtime.getDate()).padStart(2, '0');
        const hours = String(mtime.getHours()).padStart(2, '0');
        const minutes = String(mtime.getMinutes()).padStart(2, '0');
        const seconds = String(mtime.getSeconds()).padStart(2, '0');
        const fileDate = `${year}-${month}-${day}T${hours}:${minutes}:${seconds}`;

        console.log(`\nProcessing: ${relPath}`);
        console.log(`  Title: ${title} | Audio Date: ${fileDate}`);

        const isForce = process.argv.includes('--force');

        // Check if post already exists
        const existsRes = await page.evaluate(async ({ postTitle, authHeader, wpUrl }) => {
            try {
                const res = await fetch(`${wpUrl}/posts?search=${encodeURIComponent(postTitle)}`, {
                    headers: { "Authorization": authHeader }
                });
                if (res.ok) {
                    const posts = await res.json();
                    const exact = posts.find(p => (p.title?.rendered === postTitle || p.title?.raw === postTitle));
                    return exact ? { id: exact.id } : null;
                }
                return null;
            } catch (e) {
                return null;
            }
        }, { postTitle: title, authHeader: AUTH_HEADER, wpUrl: WP_URL });

        if (existsRes && !isForce) {
            console.log(`  ℹ Post already exists on WordPress, skipping: ${title} (use --force to update)`);
            skipCount++;
            continue;
        }

        // Read file binary as base64 for page.evaluate transfer
        const fileBuf = fs.readFileSync(filePath);
        const base64Data = fileBuf.toString('base64');

        // 1. Upload Media via REST API
        const mediaRes = await page.evaluate(async ({ fileName, base64Data, authHeader, wpUrl }) => {
            try {
                const byteCharacters = atob(base64Data);
                const byteNumbers = new Array(byteCharacters.length);
                for (let i = 0; i < byteCharacters.length; i++) {
                    byteNumbers[i] = byteCharacters.charCodeAt(i);
                }
                const byteArray = new Uint8Array(byteNumbers);
                const blob = new Blob([byteArray], { type: 'audio/mpeg' });

                const res = await fetch(`${wpUrl}/media`, {
                    method: "POST",
                    headers: {
                        "Authorization": authHeader,
                        "Content-Disposition": `attachment; filename="${encodeURIComponent(fileName)}"`,
                        "Content-Type": "audio/mpeg"
                    },
                    body: blob
                });
                let data;
                try {
                    data = await res.json();
                } catch(e) {
                    const text = await res.text().catch(() => "");
                    data = { message: text || e.toString() };
                }
                return { status: res.status, data: data };
            } catch (err) {
                return { status: 500, data: { message: err.toString() } };
            }
        }, { fileName, base64Data, authHeader: AUTH_HEADER, wpUrl: WP_URL });

        if (mediaRes.status !== 201 && mediaRes.status !== 200) {
            console.log(`  ⚠️ Media Upload skipped/failed (${mediaRes.status}):`, (mediaRes.data?.message || mediaRes.data).slice(0, 100));
            const fallbackAudioUrl = `https://media.weiai.ai/audio/${encodeURIComponent(fileName)}`;
            console.log(`  ℹ Creating post with CDN fallback URL: ${fallbackAudioUrl}`);

            const postContent = buildPostContent(filePath, title, fallbackAudioUrl, null);

            const postData = {
                title: title,
                content: postContent,
                status: "publish",
                date: fileDate,
                categories: [catId],
                tags: tags
            };

            const postRes = await page.evaluate(async ({ pData, authHeader, wpUrl }) => {
                try {
                    const res = await fetch(`${wpUrl}/posts`, {
                        method: "POST",
                        headers: { 
                            "Authorization": authHeader,
                            "Content-Type": "application/json" 
                        },
                        body: JSON.stringify(pData)
                    });
                    return { status: res.status, data: await res.json() };
                } catch(err) {
                    return { status: 500, data: { message: err.toString() } };
                }
            }, { pData: postData, authHeader: AUTH_HEADER, wpUrl: WP_URL });

            if (postRes.status === 201 || postRes.status === 200) {
                console.log(`  ✓ Post Published (CDN Fallback): ${postRes.data.link}`);
                successCount++;
            } else {
                console.log(`  ✗ Failed to publish post:`, postRes.status, postRes.data?.message || postRes.data);
            }
            continue;
        }

        const mediaId = mediaRes.data.id;
        const audioUrl = mediaRes.data.source_url;
        console.log(`  ✓ Media Uploaded: ID ${mediaId}, URL: ${audioUrl}`);

        // 2. Create or Update Post with Bible text and credits
        const postContent = buildPostContent(filePath, title, audioUrl, mediaId);

        const postData = {
            title: title,
            content: postContent,
            status: "publish",
            date: fileDate,
            categories: [catId],
            tags: tags,
            featured_media: mediaId
        };

        const postEndpoint = existsRes
            ? `${WP_URL}/posts/${existsRes.id}`
            : `${WP_URL}/posts`;

        const postRes = await page.evaluate(async ({ targetUrl, pData, authHeader }) => {
            try {
                const res = await fetch(targetUrl, {
                    method: "POST",
                    headers: { 
                        "Authorization": authHeader,
                        "Content-Type": "application/json" 
                    },
                    body: JSON.stringify(pData)
                });
                return { status: res.status, data: await res.json() };
            } catch(err) {
                return { status: 500, data: { message: err.toString() } };
            }
        }, { targetUrl: postEndpoint, pData: postData, authHeader: AUTH_HEADER });

        if (postRes.status === 201 || postRes.status === 200) {
            const actionText = existsRes ? "Updated" : "Published";
            console.log(`  ✓ Post ${actionText}: ${postRes.data.link}`);
            successCount++;
        } else {
            console.log(`  ✗ Failed to publish/update post:`, postRes.status, postRes.data?.message || postRes.data);
        }
    }

    console.log(`\n=== Upload Completed: ${successCount} published, ${skipCount} skipped ===`);
    await browser.close();
}

main().catch(console.error);
