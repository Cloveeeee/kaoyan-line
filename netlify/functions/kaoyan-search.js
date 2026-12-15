// ============================================================
//  实时查询代理（Netlify Serverless Function）
//  作用：浏览器直连第三方 API 会被 CORS 拦死；本函数运行在服务端，
//        由你自己的域名发出请求，因此不受同源限制，且密钥只存在于
//        Netlify 环境变量里（同学看不到、盗不走）。
//
//  需要配置的环境变量（Netlify 后台 → Site settings → Environment variables）
//    LLM_API_KEY     必填  大模型密钥（DeepSeek / 智谱 / 通义 / OpenAI 兼容均可）
//    LLM_BASE_URL    可选  默认 https://api.deepseek.com/v1
//    LLM_MODEL       可选  默认 deepseek-chat
//    SEARCH_PROVIDER 可选  联网方式：deepseek（推荐，模型自带联网，不用额外密钥）/ tavily / bocha
//    SEARCH_API_KEY  可选  仅 tavily / bocha 需要；deepseek 模式不用填
//
//  稳定性设计：模型调用若失败（网络抖动、限流、或输出不是合法 JSON），
//              会自动重试一次（第二次附带"必须只输出 JSON"的强约束），
//              避免偶发失败直接顶到页面上。
//
//  返回结构（与前端页面约定一致）：
//    { school, major, year, officialLine:{total,s1,s2,url},
//      conclusions:[{rank,title,value,probability,reasoning,sources}],
//      subjects:[{code,name,full,lineHint}],
//      analysis:{overview,trend,safetyTarget,risks},
//      sources:[{name,url,year,authority}], disagreements }
// ============================================================

const BASE = process.env.LLM_BASE_URL || "https://api.deepseek.com/v1";
const MODEL = process.env.LLM_MODEL || "deepseek-chat";
// 联网搜索服务商：deepseek（推荐，用大模型自带联网，无需额外密钥）/ tavily / bocha
const SEARCH_PROVIDER = (process.env.SEARCH_PROVIDER || "tavily").toLowerCase();
// deepseek 模式：搜索由模型自己在服务端完成，因此不需要 SEARCH_API_KEY
const MODEL_SEARCH = SEARCH_PROVIDER === "deepseek";

exports.handler = async (event) => {
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  };

  // GET / HEAD：部署后自检用。只告诉浏览器"密钥配了没有"，不泄露密钥内容
  if (event.httpMethod === "GET" || event.httpMethod === "HEAD") {
    const ready = !!process.env.LLM_API_KEY;
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        ok: true,
        service: "kaoyan-search",
        llmConfigured: ready,
        searchConfigured: !!process.env.SEARCH_API_KEY || MODEL_SEARCH,
        searchProvider: SEARCH_PROVIDER,
        llmBaseUrl: BASE,
        model: MODEL,
        hint: ready
          ? "配置就绪，可直接用 POST 查询"
          : "缺少 LLM_API_KEY：请在 Netlify 环境变量中添加后重新部署",
      }),
    };
  }

  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers, body: JSON.stringify({ error: "只接受 POST（自检请用 GET）" }) };
  }

  let req;
  try {
    req = JSON.parse(event.body || "{}");
  } catch (e) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "请求体不是合法 JSON" }) };
  }

  const LLM_KEY = process.env.LLM_API_KEY;
  if (!LLM_KEY) {
    // 未配置密钥 → 明确返回 503，前端会自动退回内置估算，页面不会空白
    return {
      statusCode: 503,
      headers,
      body: JSON.stringify({
        error: "服务端未配置 LLM_API_KEY",
        hint: "在 Netlify 后台 Environment variables 添加 LLM_API_KEY 后重新部署即可启用实时查询",
      }),
    };
  }

  const query = String(req.query || "").slice(0, 200);
  const year = String(req.year || "").slice(0, 8);
  const disc = String(req.discipline || "").slice(0, 40);
  const zone = String(req.zone || "A").slice(0, 2);

  // ---------- 1) 可选：联网搜索，拿到真实资料（支持 Tavily / 博查） ----------
  let evidence = "";
  let searchNote = "";
  const SEARCH_KEY = process.env.SEARCH_API_KEY;
  if (SEARCH_KEY && !MODEL_SEARCH) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 12000);
      const q = `${year}年 ${query} 硕士研究生 复试分数线 官网`;
      let r = null;
      let items = "";
      let answer = "";

      if (SEARCH_PROVIDER === "bocha") {
        // 博查 Web Search API（国内可用）
        r = await fetch("https://api.bochaai.com/v1/web-search", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + SEARCH_KEY },
          signal: ctl.signal,
          body: JSON.stringify({ query: q, count: 8, summary: true, freshness: "noLimit" }),
        });
        if (r.ok) {
          const d = await r.json();
          const wp = (d && d.data && d.data.webPages) || (d && d.webPages) || null;
          const arr = (wp && wp.value) || [];
          items = arr
            .map((x, i) => `[${i + 1}] ${x.name || ""}\n${x.url || ""}\n${String(x.summary || x.snippet || "").slice(0, 700)}`)
            .join("\n\n");
        }
      } else {
        // Tavily Search API
        r = await fetch("https://api.tavily.com/search", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            // Tavily 现行鉴权：Bearer 请求头；同时保留 body 里的 api_key 以兼容旧版
            Authorization: "Bearer " + SEARCH_KEY,
          },
          signal: ctl.signal,
          body: JSON.stringify({
            api_key: SEARCH_KEY,
            query: q,
            search_depth: "basic",
            max_results: 6,
            include_answer: true,
          }),
        });
        if (r.ok) {
          const d = await r.json();
          answer = d.answer || "";
          items = (d.results || [])
            .map((x, i) => `[${i + 1}] ${x.title || ""}\n${x.url || ""}\n${(x.content || "").slice(0, 700)}`)
            .join("\n\n");
        }
      }

      clearTimeout(t);
      if (r && r.ok && items) {
        evidence = (answer ? "搜索摘要：" + answer + "\n\n" : "") + items;
      } else if (r && r.ok) {
        searchNote = "搜索返回了空结果（服务：" + SEARCH_PROVIDER + "）";
      } else {
        searchNote = "搜索接口返回 HTTP " + (r ? r.status : "?") + "（服务：" + SEARCH_PROVIDER + "）";
      }
    } catch (e) {
      // 搜索失败不阻断，但要留下痕迹，便于排查（不再静默）
      searchNote = "搜索调用失败：" + (e && e.message ? e.message : String(e)) + "（服务：" + SEARCH_PROVIDER + "）";
    }
  }

  // ---------- 2) 让大模型按页面约定整理 ----------
  const system = "你是严谨的考研数据研究助手。只输出 JSON，不要输出任何多余文字。绝不编造官方分数与链接：查不到就写“未找到官方数据”。";
  const user = [
    "【查询】" + query + "（学科门类：" + (disc || "未识别") + "；地区：" + zone + "区；年份：" + year + "）",
    "",
    MODEL_SEARCH
      ? "【联网要求】本次已开启你自己（模型）的服务端联网搜索：请先检索官方来源（研招网 yz.chsi.com.cn、目标院校研究生院/招生网官网），核实后再作答，并在 sources 中给出可直接点击的官方 URL。检索不到官方数据就写“未找到官方数据”，绝不编造。仍然只输出 JSON，不要输出额外说明。\n"
      : evidence
        ? "【联网检索到的资料】\n" + evidence + "\n"
        : "【注意】本次未获得联网资料" + (searchNote ? "（" + searchNote + "）" : "（未配置搜索密钥）") + "。请只依据确凿知识作答，并明确标注“未联网核验”。\n",
    "【要求】",
    "1) 给出该校该专业" + year + "年复试线（总分、单科），并给官方来源 URL；查不到就明说不要编。",
    "1b) 若用户未指明具体专业，请给出该校" + year + "年复试基本线（校线 / 学科门类线），并明确标注这是校线而非院系专业线。",
    "2) 给 3 个可能结论，按可能性从高到低，各带 0-100 的概率与理由。",
    "3) 考试科目（含代码、满分）与各科分数要求。",
    "4) 分数分析：与国家线对比、趋势、建议安全目标分、风险。",
    "5) 来源列表（名称、URL、年份、权威度 高/中/低）。",
    "6) 只输出 JSON：",
    '{"school":"","major":"","year":' + year + ',"officialLine":{"total":"","s1":"","s2":"","url":""},',
    '"conclusions":[{"rank":1,"title":"","value":"总分 XXX 分","probability":72,"reasoning":"","sources":[""]}],',
    '"subjects":[{"code":"101","name":"思想政治理论","full":100,"lineHint":"≈47"}],',
    '"analysis":{"overview":"","trend":"","safetyTarget":"","risks":[""]},',
    '"sources":[{"name":"","url":"","year":' + year + ',"authority":"高"}],"disagreements":""}',
  ].join("\n");

  // ---------- 3) 调用大模型（失败自动重试一次） ----------
  const callModel = async (extraNudge) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 40000);
    let r;
    try {
      r = await fetch(BASE.replace(/\/+$/, "") + "/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + LLM_KEY },
        signal: ctl.signal,
        body: JSON.stringify(Object.assign(
          {
            model: MODEL,
            temperature: 0.2,
            messages: [
              { role: "system", content: system },
              { role: "user", content: user + (extraNudge ? "\n\n【重要】" + extraNudge : "") },
            ],
          },
          MODEL_SEARCH ? { tools: [{ type: "deepseek_web_search", name: "deepseek_web_search" }] } : {}
        )),
      });
    } finally {
      clearTimeout(t);
    }

    if (!r.ok) {
      let body = "";
      try { body = (await r.text()).slice(0, 140); } catch (e) { body = ""; }
      throw new Error("模型接口返回 " + r.status + (body ? "：" + body : ""));
    }
    const d = await r.json();
    const content =
      d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content;
    if (!content) throw new Error("模型返回为空");

    // 剥离 ```json 包裹，取最外层 { ... }
    const s0 = String(content).trim().replace(/^```(json)?/i, "").replace(/```$/, "").trim();
    const a = s0.indexOf("{");
    const b = s0.lastIndexOf("}");
    const jsonText = a > -1 && b > a ? s0.slice(a, b + 1) : s0;
    const parsed = JSON.parse(jsonText);               // 非法 JSON 会抛出 → 触发重试
    if (!parsed || typeof parsed !== "object") throw new Error("模型输出不是 JSON 对象");
    return parsed;
  };

  let parsed = null;
  let attempts = 0;
  let lastErr = null;
  for (let i = 1; i <= 2; i++) {
    attempts = i;
    try {
      parsed = await callModel(
        i === 1 ? "" : "上一次输出不是合法 JSON。请严格只输出一个 JSON 对象，不要任何解释文字、不要 Markdown 代码块。"
      );
      break;
    } catch (e) {
      lastErr = e;
    }
  }

  if (!parsed) {
    return {
      statusCode: 502,
      headers,
      body: JSON.stringify({
        error: "调用失败（已重试）：" + (lastErr && lastErr.message ? lastErr.message : String(lastErr)),
      }),
    };
  }

  return {
    statusCode: 200,
    headers,
    body: JSON.stringify({
      ...parsed,
      _meta: {
        searched: !!evidence || MODEL_SEARCH,
        model: MODEL,
        zone,
        searchProvider: SEARCH_PROVIDER,
        modelSearch: MODEL_SEARCH,
        searchNote,
        attempts,
      },
    }),
  };
};
