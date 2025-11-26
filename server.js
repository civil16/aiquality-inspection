require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const fsPromises = require('fs').promises;

const app = express();
const PORT = 3000;
const FEEDBACK_LOG = path.join(__dirname, 'feedback_log.jsonl');
const FEEDBACK_XLS = path.join(__dirname, 'feedback_log.xls');
const FEEDBACK_UPLOAD_DIR = path.join(__dirname, 'feedback_uploads');
const RATING_LOG = path.join(__dirname, 'rating_log.jsonl');
const RATING_XLS = path.join(__dirname, 'rating_log.xls');
const OPENAI_API_URL = 'https://api.openai.com/v1/chat/completions';

// 簡單的記憶體快取
const cache = new Map();
const CACHE_TTL = 300000; // 5分鐘

// 快取輔助函數
function getCachedData(key) {
    const cached = cache.get(key);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
        return cached.data;
    }
    cache.delete(key);
    return null;
}

function setCachedData(key, data) {
    cache.set(key, {
        data: data,
        timestamp: Date.now()
    });
}

function buildSuggestionsFromLaws(laws) {
    if (!Array.isArray(laws) || !laws.length) return '';
    return laws.map(law => {
        if (!law) return '';
        const parts = [law.title, law.chapter, law.section, law.article].filter(Boolean).join(' ');
        const reference = parts || (law.title || '相關法規');
        const detail = law.text || law.key || law.summary || law.raw || '';
        if (detail) {
            return `依據${reference}，請依規定改善：${detail}`;
        }
        return `請依據${reference}之要求改善現場安全措施。`;
    }).filter(Boolean).join('\n');
}

const KNOWLEDGE_PATH = path.join(__dirname, 'knowledge', 'knowledge_base.json');
let knowledgeIndex = new Map();

function refreshKnowledgeIndex() {
    try {
        const raw = fs.readFileSync(KNOWLEDGE_PATH, 'utf8');
        const topics = JSON.parse(raw);
        const nextIndex = new Map();
        topics.forEach(topic => {
            const topicId = topic.id || topic.title || '';
            const topicTitle = topic.title || topicId || '未命名主題';
            const entries = Array.isArray(topic.entries) ? topic.entries : [];
            entries.forEach((entry, idx) => {
                const id = `${topicId}-${idx + 1}`;
                const description = entry.description || '';
                const laws = Array.isArray(entry.laws) ? entry.laws : [];
                const images = Array.isArray(entry.images) ? entry.images : [];
                nextIndex.set(id, {
                    id,
                    topicId,
                    topicTitle,
                    index: idx + 1,
                    description,
                    descriptionPlain: description.replace(/^說明：?/, '').trim(),
                    laws,
                    images,
                    suggestion: buildSuggestionsFromLaws(laws)
                });
            });
        });
        knowledgeIndex = nextIndex;
        console.log(`📚 已載入知識庫，共 ${knowledgeIndex.size} 筆案例。`);
    } catch (err) {
        console.warn('⚠️ 無法載入 knowledge_base.json，將僅使用請求內的候選資料。', err.message);
        knowledgeIndex = new Map();
    }
}

const MATERIAL_KEYWORDS = [
    '材料', '堆放', '堆置', '物料', '堆積', '堆疊', '堆料', '鋼筋', '鋼管', '模板', '木料',
    '木材', '砂石', '器材', '雜亂', '凌亂', '堆成', '堆在', '堵塞', '阻塞', '堆滿', '堆置區'
];
const FALL_KEYWORDS = [
    '墜落', '高處', '護欄', '安全網', '安全帶', '母索', '施工架', '臨邊', '外牆', '吊籃',
    '防墜', '攀爬', '未設置護欄', '缺少護欄', '高空', '平台'
];

function deriveCandidateKeywords(candidate) {
    const content = [
        candidate.topic || '',
        candidate.topicId || '',
        candidate.description || ''
    ].join(' ').toLowerCase();

    const hints = new Set();
    const topicIdLower = (candidate.topicId || '').toLowerCase();
    const hasMaterial = MATERIAL_KEYWORDS.some(word => content.includes(word));
    const hasFall = FALL_KEYWORDS.some(word => content.includes(word));

    if (topicIdLower.includes('材料')) {
        hints.add('材料堆放');
    }
    if (topicIdLower.includes('墜落') || topicIdLower.includes('防護')) {
        hints.add('墜落防護');
    }

    if (!hints.has('材料堆放') && !topicIdLower.includes('墜落') && hasMaterial) {
        hints.add('材料堆放');
    }
    if (!hints.has('墜落防護') && !topicIdLower.includes('材料') && hasFall) {
        hints.add('墜落防護');
    }

    if (candidate.topicId && !hints.size) {
        hints.add(candidate.topicId);
    }
    return Array.from(hints);
}

function lookupKnowledgeEntry(candidate) {
    if (!candidate) return null;
    if (candidate.id && knowledgeIndex.has(candidate.id)) {
        return knowledgeIndex.get(candidate.id);
    }
    if (candidate.topicId) {
        const desc = (candidate.description || '').replace(/^說明：?/, '').trim();
        const descSnippet = desc.slice(0, 40);
        for (const entry of knowledgeIndex.values()) {
            if (entry.topicId !== candidate.topicId) continue;
            if (!descSnippet || entry.descriptionPlain.includes(descSnippet)) {
                return entry;
            }
        }
    }
    return null;
}

// 啟用CORS和JSON解析
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(__dirname)));

// 啟動時計載知識庫
refreshKnowledgeIndex();

function escapeHtml(str=''){
    return String(str || '').replace(/[&<>"']/g, s=>({
        '&':'&amp;',
        '<':'&lt;',
        '>':'&gt;',
        '"':'&quot;',
        "'":'&#39;'
    }[s]));
}

async function rebuildFeedbackWorkbook(){
    try{
        await fsPromises.access(FEEDBACK_LOG, fs.constants.F_OK);
    }catch{
        return;
    }
    try{
        const raw = await fsPromises.readFile(FEEDBACK_LOG, 'utf8');
        const lines = raw.split('\n').map(line=>line.trim()).filter(Boolean);
        if(!lines.length){
            await fsPromises.writeFile(FEEDBACK_XLS, '', 'utf8');
            return;
        }
        const rows = lines.map(line=>{
            try{
                return JSON.parse(line);
            }catch{
                return null;
            }
        }).filter(Boolean);
        const headers = ['序號','建立時間','使用者','回饋類型','Email','回饋內容','附件名稱','附件路徑','附件類型','附件大小(bytes)'];
        const tableRows = rows.map((record, idx)=>{
            const file = record.file || {};
            return `<tr>
                <td>${idx+1}</td>
                <td>${escapeHtml(record.createdAt || '')}</td>
                <td>${escapeHtml(record.user || '')}</td>
                <td>${escapeHtml(record.type || '')}</td>
                <td>${escapeHtml(record.email || '')}</td>
                <td>${escapeHtml(record.message || '')}</td>
                <td>${escapeHtml(file.originalName || '')}</td>
                <td>${escapeHtml(file.storedPath || '')}</td>
                <td>${escapeHtml(file.type || '')}</td>
                <td>${file.size || ''}</td>
            </tr>`;
        }).join('\n');
        const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
table{border-collapse:collapse;width:100%;}
th,td{border:1px solid #d1d5db;padding:6px 10px;font-family:"Microsoft JhengHei",Arial,sans-serif;font-size:13px;}
th{background:#f3f4f6;text-align:left;}
tr:nth-child(even){background:#f9fafb;}
</style>
</head>
<body>
<table>
  <thead>
    <tr>${headers.map(h=>`<th>${escapeHtml(h)}</th>`).join('')}</tr>
  </thead>
  <tbody>
    ${tableRows}
  </tbody>
</table>
</body>
</html>`;
        await fsPromises.writeFile(FEEDBACK_XLS, html, 'utf8');
    }catch(err){
        console.warn('無法更新 feedback Excel', err.message);
    }
}

async function rebuildRatingWorkbook(){
    try{
        await fsPromises.access(RATING_LOG, fs.constants.F_OK);
    }catch{
        return;
    }
    try{
        const raw = await fsPromises.readFile(RATING_LOG, 'utf8');
        const lines = raw.split('\n').map(line=>line.trim()).filter(Boolean);
        if(!lines.length){
            await fsPromises.writeFile(RATING_XLS, '', 'utf8');
            return;
        }
        const rows = lines.map(line=>{
            try{
                return JSON.parse(line);
            }catch{
                return null;
            }
        }).filter(Boolean);
        const headers = ['序號','建立時間','照片ID','檔名','主題','來源','描述','缺失說明','缺失內容分數','潛在缺失分數','場景描述分數','法規合適分數','評分筆數','平均分數'];
        const body = rows.map((record, idx)=>{
            const ratings = record.ratings || {};
            return `<tr>
                <td>${idx+1}</td>
                <td>${escapeHtml(record.createdAt || '')}</td>
                <td>${escapeHtml(record.photoId || '')}</td>
                <td>${escapeHtml(record.fileName || '')}</td>
                <td>${escapeHtml(record.topicTitle || '')}</td>
                <td>${escapeHtml(record.source || '')}</td>
                <td>${escapeHtml(record.description || '')}</td>
                <td>${escapeHtml(record.discussion || '')}</td>
                <td>${ratings.content ?? ''}</td>
                <td>${ratings.potential ?? ''}</td>
                <td>${ratings.scene ?? ''}</td>
                <td>${ratings.law ?? ''}</td>
                <td>${record.stats?.reviewers ?? ''}</td>
                <td>${record.stats?.average ?? ''}</td>
            </tr>`;
        }).join('\n');
        const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
table{border-collapse:collapse;width:100%;}
th,td{border:1px solid #d1d5db;padding:6px 10px;font-family:"Microsoft JhengHei",Arial,sans-serif;font-size:13px;}
th{background:#f3f4f6;text-align:left;}
tr:nth-child(even){background:#f9fafb;}
</style>
</head>
<body>
<table>
  <thead>
    <tr>${headers.map(h=>`<th>${escapeHtml(h)}</th>`).join('')}</tr>
  </thead>
  <tbody>
    ${body}
  </tbody>
</table>
</body>
</html>`;
        await fsPromises.writeFile(RATING_XLS, html, 'utf8');
    }catch(err){
        console.warn('無法更新 rating Excel', err.message);
    }
}

async function generateImprovementSuggestion(description, laws=[]){
    if(!description || typeof description !== 'string') return '';
    const lawEntries = Array.isArray(laws) ? laws : [];
    const list = lawEntries
        .map((law, idx)=>{
            const chapter = law?.chapter || law?.title || '';
            const article = law?.article || '';
            const key = law?.key || law?.summary || law?.text || '';
            if(!chapter && !article && !key) return '';
            return `${idx+1}. ${chapter} ${article} ${key}`.trim();
        })
        .filter(Boolean);
    const lawText = list.length ? list.join('\n') : '未提供法規';
    const systemPrompt = '你是工地安全改善顧問，負責針對既有缺失與法規，提出具體可執行的改善措施。';
    const userPrompt = [
        '以下是已確認的缺失內容與適用法規，請提出 2~3 條改善建議：',
        `缺失內容：${description}`,
        `相關法規：\n${lawText}`,
        '請遵循：',
        '1. 僅依上述資訊提出建議，不得引用未提供的法規或另類推測。',
        '2. 每條建議都要具體描述「應做的動作 + 責任單位/人 + 建議完成時程或頻率」。',
        '3. 直接以多條列點輸出，不需要前綴文字或總結。'
    ].join('\n\n');
    try{
        const data = await callOpenAiChat({
            messages:[
                { role:'system', content:systemPrompt },
                { role:'user', content:userPrompt }
            ],
            temperature:0.3
        });
        const content = data?.choices?.[0]?.message?.content;
        if(Array.isArray(content)){
            return content.map(part=>part.text || '').join('').trim();
        }
        return typeof content === 'string' ? content.trim() : '';
    }catch(err){
        console.warn('generateImprovementSuggestion 失敗', err.message || err);
        throw err;
    }
}

// 代理路由處理OpenAI API請求
app.post('/api/openai', async (req, res) => {
    try {
        const { requestData } = req.body;
        if (!requestData || typeof requestData !== 'object') {
            return res.status(400).json({ error: '請求數據是必需的' });
        }
        const data = await callOpenAiChat(requestData);
        res.json(data);
    } catch (error) {
        console.error('OpenAI代理服務器錯誤:', error);
        res.status(500).json({
            error: '服務器內部錯誤',
            details: error.message
        });
    }
});

// 收集使用者回饋
app.post('/api/feedback', async (req, res) => {
    try {
        const { user = '', type = 'issue', message = '', email = '', file } = req.body || {};
        if (!message || typeof message !== 'string' || !message.trim()) {
            return res.status(400).json({ error: '回饋內容為必填欄位' });
        }
        const record = {
            user: (user || '匿名').trim(),
            type,
            message: message.trim(),
            email: (email || '').trim(),
            createdAt: new Date().toISOString()
        };
        if (file && file.data) {
            await fsPromises.mkdir(FEEDBACK_UPLOAD_DIR, { recursive: true });
            const safeName = (file.name || 'attachment').replace(/[^a-zA-Z0-9._-]/g, '_');
            const filePath = path.join(FEEDBACK_UPLOAD_DIR, `${Date.now()}-${safeName}`);
            const buffer = Buffer.from(file.data, 'base64');
            await fsPromises.writeFile(filePath, buffer);
            record.file = {
                originalName: file.name || safeName,
                storedPath: filePath,
                type: file.type || 'application/octet-stream',
                size: buffer.length
            };
        }
        const line = JSON.stringify(record) + '\n';
        await fsPromises.appendFile(FEEDBACK_LOG, line, 'utf8');
        await rebuildFeedbackWorkbook();
        res.json({ ok: true });
    } catch (err) {
        console.error('回饋儲存失敗', err);
        res.status(500).json({ error: '伺服器無法儲存回饋，請稍後再試。' });
    }
});

// AI 圖片匹配
app.post('/api/image-report', async (req, res) => {
    try {
        const apiKey = process.env.OPENAI_API_KEY;
        if (!apiKey || typeof apiKey !== 'string' || !apiKey.startsWith('sk-')) {
            return res.status(500).json({ error: 'OpenAI API密鑰未正確設定，請在環境變數 OPENAI_API_KEY 中配置。' });
        }

        const { imageData, candidates: rawCandidates } = req.body || {};
        if (!imageData || typeof imageData !== 'object' || typeof imageData.base64Data !== 'string') {
            return res.status(400).json({ error: '缺少圖片資料' });
        }
        if (!Array.isArray(rawCandidates) || !rawCandidates.length) {
            return res.status(400).json({ error: '缺少候選案例資料' });
        }

        const safeMediaType = typeof imageData.mediaType === 'string' && imageData.mediaType.includes('/')
            ? imageData.mediaType
            : 'image/png';
        const dataUrl = `data:${safeMediaType};base64,${imageData.base64Data}`;

        const normalizeCandidate = (candidate) => {
        const knowledgeEntry = lookupKnowledgeEntry(candidate);
        const rank = typeof candidate.rank === 'number' ? candidate.rank : Number.MAX_SAFE_INTEGER;
        const sourceLaws = knowledgeEntry?.laws?.length
            ? knowledgeEntry.laws
            : (Array.isArray(candidate.laws) ? candidate.laws : []);
        const laws = sourceLaws.slice(0, 6).map(law => ({
            title: law?.title || '',
            chapter: law?.chapter || '',
            section: law?.section || '',
            article: law?.article || '',
            summary: law?.summary || law?.text || law?.raw || '',
            key: law?.key || law?.summary || law?.text || law?.raw || '',
            text: law?.text || law?.summary || law?.raw || ''
        }));
        const combinedCandidateForKeywords = {
            topic: candidate.topic || knowledgeEntry?.topicTitle || '',
            topicId: candidate.topicId || knowledgeEntry?.topicId || '',
            description: `${candidate.description || ''} ${knowledgeEntry?.descriptionPlain || ''}`
        };
        const keywords = deriveCandidateKeywords(combinedCandidateForKeywords);
        const coherentTopic = candidate.topic || knowledgeEntry?.topicTitle || '';
        const coherentTopicId = candidate.topicId || knowledgeEntry?.topicId || '';
        const knowledgeDescription = knowledgeEntry?.descriptionPlain || '';
        const primaryDescription = knowledgeDescription || (candidate.description || '');
        const trimmedDescription = primaryDescription.slice(0, 600);
        const knowledgeSummary = knowledgeEntry
            ? {
                topicTitle: knowledgeEntry.topicTitle,
                description: knowledgeDescription,
                laws: laws
            }
            : null;
        return {
            id: candidate.id,
            topic: coherentTopic,
            topicId: coherentTopicId,
            knowledgeTitle: knowledgeEntry?.topicTitle || '',
            description: trimmedDescription,
            knowledgeDescription,
            laws,
            knowledgeSummary,
            keywords,
            rank,
            suggestion: candidate.suggestion || knowledgeEntry?.suggestion || buildSuggestionsFromLaws(laws),
            knowledgeImages: knowledgeEntry?.images || []
        };
        };

        const normalizedCandidates = rawCandidates.map(normalizeCandidate);
        const promptCandidates = normalizedCandidates.slice(0, 8);
        const candidateText = JSON.stringify(promptCandidates, null, 2);

        const context = req.body.context || {};
        const contextLines = [];
        if (context.topic) contextLines.push(`使用者補充主題：${context.topic}`);
        if (context.description) contextLines.push(`使用者補充描述：${context.description}`);
        const contextText = contextLines.length ? contextLines.join('\n') : '（未額外提供文字描述）';

        const systemPrompt = '你是一名嚴謹的工地安全稽核專家。請只能在提供的候選案例中選擇最相符的一筆，並依照片畫面撰寫缺失內容，禁止引用候選以外的法規或自創內容。';
        const heuristicText = [
            '- 知識庫僅提供「墜落防護」與「材料堆放」兩類案例，你只能從中挑選，嚴禁自創或混合新的缺失類別。',
            '- 看到堆疊或散亂的鋼筋、模板、木材、水泥袋、鋼管、腳手架或鐵支撐等材料，且阻礙通道或無妥善固定時，通常屬於「材料堆放」。',
            '- 看到人員在高處、臨邊或缺乏護欄、安全帶、安全網等防護設備時，通常屬於「墜落防護」。',
            '- 若照片缺乏對應的結構特徵（例如沒有高處作業痕跡或沒有勞工在高處），不可選擇墜落防護案例。',
            '- 描述缺失內容時必須精準引用照片中可辨識的物件名稱：看見的是鋼管/鐵支撐/腳手架構件就寫鋼管或鐵支撐；只有在照片清楚出現帶肋鋼條或捆束鋼筋時才能使用「鋼筋」字樣；若材質不明則以「金屬支撐構件」等中性詞描述，不得臆測或憑印象取代。',
            '- 在 description 中優先描述照片實際畫面與所選案例的 knowledgeSummary 交集，不得加入沒有在照片中看到的物品或情境。',
            '- 每個候選的 keywords 欄位提供判斷線索：包含「材料堆放」代表描述材料雜亂堆置；包含「墜落防護」代表涉及高處或臨邊防護。'
        ].join('\n');
        const userPrompt = [
            '上傳的圖片即為現場照片。',
            contextText,
            `候選缺失案例（JSON 陣列，請僅從中擇一）：\n${candidateText}`,
            `照片特徵判斷提示：\n${heuristicText}`,
            '請依下列步驟回答：',
            '0. 逐一閱讀每個候選的 knowledgeSummary（說明、法規、keywords），僅能在這三個案例間做選擇，嚴禁引用名單以外的資訊。',
            '1. 比對照片畫面與候選內容：\n   - 若看到材料雜亂堆置、阻塞、未固定等情境，應選擇 keywords 含「材料堆放」的候選。\n   - 僅在照片明確呈現高處或臨邊作業，且缺乏護欄、安全帶或安全網時，才可選擇「墜落防護」。\n   - 與照片不符的候選不得選用；若三者都不完全符合，請選擇最接近者並在 reason 中說明關鍵特徵。',
            '2. 撰寫 description / reason 時務必與實際畫面吻合：\n   - 描述只能根據照片中可辨識的物件（例如鋼管、鐵支撐、腳手架構件），不能臆測為鋼筋或其他未出現的材料。\n   - 「鋼筋」一詞僅能在照片清楚看到帶肋鋼條或成束鋼筋時使用；無法辨識時以「金屬支撐構件」等中性詞表示。\n   - reason 需逐點列出照片中的關鍵證據。',
            '3. 僅以 JSON 物件回傳判斷結果，格式如下：\n{\n  "id": "候選ID，只能來自提供的列表",\n  "description": "依照片畫面撰寫20~80字的事實描述，禁止引用未提供的法規",\n  "reason": "為何選此案例，逐點列出照片中的關鍵線索",\n  "confidence": "高 | 中 | 低"\n}\n- 嚴禁回傳 JSON 以外的內容，也不得創建不存在的 ID。\n- 法規、改善建議由系統自動套用，請勿在 description 或 reason 中撰寫法規條文。'
        ].join('\n\n');

        const fetch = (await import('node-fetch')).default;
        const response = await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({
                model: 'gpt-4o-mini',
                response_format: { type: 'json_object' },
                messages: [
                    { role: 'system', content: systemPrompt },
                    {
                        role: 'user',
                        content: [
                            { type: 'text', text: userPrompt },
                            { type: 'image_url', image_url: { url: dataUrl } }
                        ]
                    }
                ]
            })
        });

        const data = await response.json();
        if (!response.ok) {
            return res.status(response.status).json(data);
        }

        let parsed = null;
        try {
            const content = data.choices?.[0]?.message?.content;
            if (typeof content === 'string') {
                parsed = JSON.parse(content);
            }
        } catch (err) {
            parsed = null;
        }

        if (!parsed || typeof parsed !== 'object' || !parsed.id) {
            return res.status(502).json({ error: 'AI 回傳格式無法解析', raw: data });
        }

        const candidateLookup = new Map(normalizedCandidates.map(c => [c.id, c]));
        let selectedCandidate = candidateLookup.get(parsed.id) || normalizedCandidates[0] || null;

        const contextTopic = (context.topic || '').toLowerCase();
        const contextDescription = (context.description || '').toLowerCase();
        const contextMentionsFall = /墜落|防護|高處|臨邊/.test(`${contextTopic} ${contextDescription}`);

        const MATERIAL_PATTERN = /材料|堆放|堆置|堆疊|堆積|堆料|物料|模板|木材|鋼筋|鋼管|木棧板|廢料|垃圾|雜物|阻塞|雜亂/;
        const FALL_PATTERN = /墜落|防護|臨邊|高處|護欄|安全帶|安全網|母索|作業平台|護網/;
        const contextMentionsMaterial = MATERIAL_PATTERN.test(`${contextTopic} ${contextDescription}`);
        const parsedDescription = typeof parsed.description === 'string' ? parsed.description.toLowerCase() : '';
        const parsedMentionsMaterial = MATERIAL_PATTERN.test(parsedDescription);
        const parsedMentionsFall = FALL_PATTERN.test(parsedDescription);

        const classifyCandidate = (candidate) => {
            if (!candidate) return { isMaterial: false, isFall: false };
            const keywords = Array.isArray(candidate.keywords) ? candidate.keywords.map(k => String(k).toLowerCase()) : [];
            const topicText = `${candidate.topic || ''} ${candidate.topicId || ''} ${candidate.knowledgeSummary?.topicTitle || ''}`.toLowerCase();
            const descriptionText = `${candidate.knowledgeDescription || ''} ${candidate.description || ''}`.toLowerCase();
            const combinedText = `${topicText} ${descriptionText}`;
            const isMaterial = keywords.includes('材料堆放') || MATERIAL_PATTERN.test(combinedText);
            const isFall = keywords.includes('墜落防護') || FALL_PATTERN.test(combinedText);
            return { isMaterial, isFall };
        };

        const classifiedCandidates = normalizedCandidates.map(candidate => ({
            candidate,
            rank: typeof candidate.rank === 'number' ? candidate.rank : Number.MAX_SAFE_INTEGER,
            ...classifyCandidate(candidate)
        }));

        let fallbackTriggered = false;
        if (classifiedCandidates.length) {
            const materialCandidate = classifiedCandidates
                .filter(item => item.isMaterial)
                .sort((a, b) => a.rank - b.rank)[0] || null;
            const fallCandidate = classifiedCandidates
                .filter(item => item.isFall)
                .sort((a, b) => a.rank - b.rank)[0] || null;
            const selectedClass = classifyCandidate(selectedCandidate);
            const selectedRank = typeof selectedCandidate?.rank === 'number'
                ? selectedCandidate.rank
                : Number.MAX_SAFE_INTEGER;

            const shouldUseMaterial =
                (!contextMentionsFall || contextMentionsMaterial || parsedMentionsMaterial) &&
                materialCandidate &&
                (
                    !selectedClass.isMaterial ||
                    (selectedClass.isFall && materialCandidate.candidate.id !== selectedCandidate?.id) ||
                    materialCandidate.rank < selectedRank
                );

            const shouldUseFall =
                (
                    contextMentionsFall ||
                    parsedMentionsFall ||
                    (!materialCandidate && fallCandidate)
                ) &&
                fallCandidate &&
                (
                    !selectedClass.isFall ||
                    (selectedClass.isMaterial && fallCandidate.candidate.id !== selectedCandidate?.id) ||
                    fallCandidate.rank < selectedRank
                );

            if (shouldUseMaterial) {
                console.warn('⚖️ AI 將結果校正為材料堆放案例', {
                    selectedId: selectedCandidate?.id,
                    fallbackId: materialCandidate.candidate.id
                });
                selectedCandidate = materialCandidate.candidate;
                fallbackTriggered = true;
            } else if (shouldUseFall) {
                console.warn('⚖️ AI 將結果校正為墜落防護案例', {
                    selectedId: selectedCandidate?.id,
                    fallbackId: fallCandidate.candidate.id
                });
                selectedCandidate = fallCandidate.candidate;
                fallbackTriggered = true;
            }
        }

        const sanitizeLaw = (law) => ({
            title: law?.title || '',
            chapter: law?.chapter || '',
            section: law?.section || '',
            article: law?.article || '',
            key: law?.key || law?.summary || law?.text || law?.raw || '',
            text: law?.text || law?.summary || law?.raw || ''
        });

        const switchedById = selectedCandidate && parsed.id && selectedCandidate.id && selectedCandidate.id !== parsed.id;
        const switchedCandidate = switchedById || fallbackTriggered;

        const knowledgeLaws = selectedCandidate?.knowledgeSummary?.laws || [];
        const resolvedLaws = (knowledgeLaws.length
            ? knowledgeLaws
            : (selectedCandidate?.laws || [])
        ).map(sanitizeLaw);
        const finalId = switchedCandidate
            ? (selectedCandidate?.id || parsed.id || '')
            : (parsed.id || selectedCandidate?.id || '');

        const resolvedTopic = selectedCandidate?.topic || selectedCandidate?.topicId || '';
        const resolvedDescription = (typeof parsed.description === 'string' && parsed.description.trim())
            ? parsed.description.trim()
            : (selectedCandidate?.knowledgeDescription || selectedCandidate?.description || '');
        const resolvedSuggestion = selectedCandidate?.suggestion || buildSuggestionsFromLaws(resolvedLaws);
        const resolvedSummary = switchedCandidate
            ? `依據知識庫案例「${selectedCandidate?.topic || selectedCandidate?.topicId || finalId}」進行判斷，請儘速改善。`
            : (selectedCandidate ? `依據知識庫案例「${selectedCandidate.topic || selectedCandidate.topicId}」進行判斷，請儘速改善。` : '');
        const keywordHint = selectedCandidate?.keywords?.length ? `關鍵線索：${selectedCandidate.keywords.join('、')}。` : '';
        const parsedReasonText = typeof parsed.reason === 'string' ? parsed.reason.trim() : '';
        const baseReason = parsedReasonText || (selectedCandidate ? `照片特徵與案例 ${selectedCandidate.id} 描述相符。` : '');
        const resolvedReason = `${baseReason}${keywordHint ? ` ${keywordHint}` : ''}${fallbackTriggered ? '（系統偵測重新選擇較符合的案例）' : ''}`.trim();
        const topicText = (selectedCandidate?.topic || selectedCandidate?.topicId || '').toLowerCase();
        const resolvedSeverity = /材料/.test(topicText) ? '一般' : '重大';
        let aiImprovement = '';
        try{
            aiImprovement = await generateImprovementSuggestion(resolvedDescription, resolvedLaws);
        }catch(err){
            console.warn('AI 改善建議生成失敗', err.message || err);
        }
        const finalSuggestion = aiImprovement || resolvedSuggestion;

        res.json({
            id: finalId,
            topic: resolvedTopic,
            topicId: selectedCandidate?.topicId || '',
            description: resolvedDescription,
            severity: resolvedSeverity,
            dueDays: 0,
            penalty: 0,
            laws: resolvedLaws,
            suggestion: finalSuggestion,
            improvement: aiImprovement,
            summary: resolvedSummary,
            reason: resolvedReason,
            confidence: parsed.confidence || '',
            keywords: selectedCandidate?.keywords || [],
            knowledgeSummary: selectedCandidate?.knowledgeSummary || null,
            knowledgeImages: selectedCandidate?.knowledgeImages || []
        });
    } catch (error) {
        console.error('AI 圖片匹配錯誤:', error);
        res.status(500).json({
            error: 'AI 圖片匹配失敗',
            details: error.message
        });
    }
});

// 代理路由處理Anthropic API請求
app.post('/api/anthropic', async (req, res) => {
    try {
        const { apiKey, requestData } = req.body;
        
        // 輸入驗證
        if (!apiKey || typeof apiKey !== 'string') {
            return res.status(400).json({ error: 'API密鑰是必需的' });
        }
        
        if (!requestData || typeof requestData !== 'object') {
            return res.status(400).json({ error: '請求數據是必需的' });
        }
        
        // 驗證API密鑰格式
        if (!apiKey.startsWith('sk-ant-api03-')) {
            return res.status(400).json({ error: 'API密鑰格式不正確' });
        }

        // 使用動態import來導入node-fetch
        const fetch = (await import('node-fetch')).default;
        
        const response = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': apiKey,
                'anthropic-version': '2023-06-01'
            },
            body: JSON.stringify(requestData)
        });

        const data = await response.json();
        
        if (!response.ok) {
            return res.status(response.status).json(data);
        }
        
        res.json(data);
    } catch (error) {
        console.error('代理服務器錯誤:', error);
        res.status(500).json({ 
            error: '服務器內部錯誤', 
            details: error.message 
        });
    }
});

// 獲取檢查類型數據
app.get('/api/inspection-types', async (req, res) => {
    try {
        // 嘗試從快取獲取數據
        const cacheKey = 'inspection_types';
        const cachedData = getCachedData(cacheKey);
        
        if (cachedData) {
            console.log('從快取返回檢查類型數據');
            return res.json(cachedData);
        }
        
        const data = await fsPromises.readFile(path.join(__dirname, 'inspection_types.json'), 'utf8');
        const parsedData = JSON.parse(data);
        
        // 儲存到快取
        setCachedData(cacheKey, parsedData);
        
        res.json(parsedData);
    } catch (error) {
        console.error('讀取檢查類型數據錯誤:', error);
        res.status(500).json({ error: '無法讀取檢查類型數據' });
    }
});

// 保存檢查類型數據
app.post('/api/inspection-types', async (req, res) => {
    try {
        // 輸入驗證
        if (!req.body || typeof req.body !== 'object') {
            return res.status(400).json({ error: '無效的請求數據' });
        }
        
        // 驗證必要欄位
        const { inspectionTypes, currentType } = req.body;
        if (!inspectionTypes || typeof inspectionTypes !== 'object') {
            return res.status(400).json({ error: '缺少檢查類型數據' });
        }
        
        if (!currentType || typeof currentType !== 'string') {
            return res.status(400).json({ error: '缺少當前類型設定' });
        }
        
        const data = JSON.stringify(req.body, null, 2);
        await fsPromises.writeFile(path.join(__dirname, 'inspection_types.json'), data, 'utf8');
        
        // 更新快取
        setCachedData('inspection_types', req.body);
        
        res.json({ success: true, message: '檢查類型數據已儲存' });
    } catch (error) {
        console.error('儲存檢查類型數據錯誤:', error);
        res.status(500).json({ error: '無法儲存檢查類型數據' });
    }
});

// 刪除檢查類型
app.delete('/api/inspection-types/:typeId', async (req, res) => {
    try {
        const typeId = req.params.typeId;
        
        // 輸入驗證
        if (!typeId || typeof typeId !== 'string' || typeId.trim() === '') {
            return res.status(400).json({ error: '無效的檢查類型ID' });
        }
        
        const data = await fsPromises.readFile(path.join(__dirname, 'inspection_types.json'), 'utf8');
        const inspectionData = JSON.parse(data);
        
        if (!inspectionData.inspectionTypes[typeId]) {
            return res.status(404).json({ error: '檢查類型不存在' });
        }
        
        // 不允許刪除預設的鋼筋檢查類型
        if (typeId === 'rebar') {
            return res.status(400).json({ error: '無法刪除預設的鋼筋檢查類型' });
        }
        
        delete inspectionData.inspectionTypes[typeId];
        
        // 如果刪除的是當前類型，切換到鋼筋檢查
        if (inspectionData.currentType === typeId) {
            inspectionData.currentType = 'rebar';
        }
        
        const newData = JSON.stringify(inspectionData, null, 2);
        await fsPromises.writeFile(path.join(__dirname, 'inspection_types.json'), newData, 'utf8');
        
        // 更新快取
        setCachedData('inspection_types', inspectionData);
        
        res.json({ success: true, message: '檢查類型已刪除' });
    } catch (error) {
        console.error('刪除檢查類型錯誤:', error);
        res.status(500).json({ error: '無法刪除檢查類型' });
    }
});

// 解析檢查表
app.post('/api/parse-checklist', async (req, res) => {
    try {
        const { apiKey, imageData, checklistName } = req.body;
        
        if (!apiKey) {
            return res.status(400).json({ error: 'API密鑰是必需的' });
        }

        // 使用動態import來導入node-fetch
        const fetch = (await import('node-fetch')).default;
        
        const response = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': apiKey,
                'anthropic-version': '2023-06-01'
            },
            body: JSON.stringify({
                "model": "claude-3-7-sonnet-20250219",
                "max_tokens": 4000,
                "messages": [{
                    "role": "user",
                    "content": [{
                        "type": "text",
                        "text": `請仔細分析這份品質檢查表，提取出所有的檢查項目和對應的檢查標準。

請按照以下JSON格式回應，不要包含任何其他文字：

{
  "name": "${checklistName || '自訂檢查項目'}",
  "description": "從檢查表中提取的檢查項目",
  "items": [
    {
      "name": "檢查項目名稱",
      "icon": "🔧",
      "standard": "具體的檢查標準或要求"
    }
  ]
}

注意事項：
1. 請提取所有能識別的檢查項目
2. 為每個項目選擇合適的emoji圖標
3. 檢查標準要具體明確
4. 只回應JSON格式，不要額外說明`
                    }, {
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": imageData.mediaType,
                            "data": imageData.base64Data
                        }
                    }]
                }]
            })
        });

        const data = await response.json();
        
        if (!response.ok) {
            return res.status(response.status).json(data);
        }
        
        res.json(data);
    } catch (error) {
        console.error('解析檢查表錯誤:', error);
        res.status(500).json({ 
            error: '解析檢查表失敗', 
            details: error.message 
        });
    }
});

// 提供靜態文件
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'rebar_inspection_tool.html'));
});

app.listen(PORT, () => {
    console.log(`🚀 代理服務器運行在 http://localhost:${PORT}`);
    console.log(`📝 打開瀏覽器訪問 http://localhost:${PORT} 來使用鋼筋檢查工具`);
});
async function callOpenAiChat({ model='gpt-4o-mini', messages=[], responseFormat, temperature=0.2 }){
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey || typeof apiKey !== 'string' || !apiKey.startsWith('sk-')) {
        throw new Error('OpenAI API密鑰未正確設定');
    }
    const fetch = (await import('node-fetch')).default;
    const body = {
        model,
        temperature,
        messages
    };
    if(responseFormat){
        body.response_format = responseFormat;
    }
    const resp = await fetch(OPENAI_API_URL, {
        method:'POST',
        headers:{
            'Content-Type':'application/json',
            'Authorization':`Bearer ${apiKey}`
        },
        body: JSON.stringify(body)
    });
    const data = await resp.json();
    if(!resp.ok){
        const err = new Error('OpenAI API 呼叫失敗');
        err.status = resp.status;
        err.payload = data;
        throw err;
    }
    return data;
}
app.post('/api/improvement', async (req, res) => {
    try{
        const { description, laws } = req.body || {};
        if(!description || typeof description !== 'string'){
            return res.status(400).json({ error:'缺少缺失內容描述' });
        }
        const aiText = await generateImprovementSuggestion(description, laws);
        if(!aiText){
            return res.status(502).json({ error:'AI 沒有回應內容' });
        }
        res.json({ suggestions: aiText });
    }catch(err){
        console.error('AI 改善建議錯誤:', err);
        const status = err.status || 500;
        res.status(status).json({ error:'無法產生改善建議', details: err.payload || err.message });
    }
});

app.post('/api/ratings', async (req, res) => {
    try{
        const { photoId, ratings, topicTitle, description, source, uploadedAt, fileName, discussion, stats } = req.body || {};
        if(!photoId || typeof ratings !== 'object'){
            return res.status(400).json({ error:'缺少照片 ID 或評分資料' });
        }
        const record = {
            photoId,
            ratings,
            topicTitle: topicTitle || '',
            description: description || '',
            discussion: discussion || '',
            source: source || '',
            fileName: fileName || '',
            uploadedAt: uploadedAt || '',
            createdAt: new Date().toISOString(),
            stats: stats || null
        };
        await fsPromises.appendFile(RATING_LOG, JSON.stringify(record) + '\n', 'utf8');
        await rebuildRatingWorkbook();
        res.json({ ok: true });
    }catch(err){
        console.error('評分儲存失敗', err);
        res.status(500).json({ error:'無法儲存評分紀錄', details: err.message });
    }
});
