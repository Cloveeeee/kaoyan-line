# 路线 A 部署说明（实时查询）

目标：把「考研分数线整理与查询」做成**打开链接就能实时查询**的站点。
关键点：实时查询靠服务端函数 `netlify/functions/kaoyan-search.js` 完成——
密钥只存在服务端环境变量里，同学打开链接**零配置**即可用。

---

## 重要前提：拖拽上传（Netlify Drop）不能部署函数

官方文档里，函数（Functions）的部署方式只有三种：

1. 把代码放到 Git 仓库（GitHub / GitLab 等），在 Netlify 里连接仓库 → 自动部署
2. Netlify CLI（需要本机装 Node.js）
3. Netlify API

**拖拽上传只会发布静态文件，不会带上 `netlify/functions/`。**
所以之前那个 `bespoke-vacherin-da7772.netlify.app` 站点（拖拽来的）无法承载实时查询。

另外：**匿名 Drop 站点不能配置环境变量**，必须先归属到你的 Netlify 账号。

---

## 推荐做法（不需要在本机安装任何工具）

### 第 1 步：把本文件夹放进 GitHub

1. 登录 github.com → 右上角 **+ → New repository** → 名字随意（如 `kaoyan-lines`）→ **Create**
2. 进入仓库 → **Add file → Upload files**
3. 把本文件夹里的**全部内容**拖进去，确保仓库根目录长这样：

```
index.html
kaoyan-wechat.html
selftest.html
netlify.toml
netlify/
  functions/
    kaoyan-search.js
```

4. 点 **Commit changes**

### 第 2 步：在 Netlify 连接该仓库

1. app.netlify.com → **Add new project → Import an existing project**
2. 选 **GitHub** → 授权 → 选中刚建的仓库
3. 构建设置（**保持默认即可，本页无需构建**）：
   - Build command：**留空**
   - Publish directory：`.`（仓库根目录）
   - Functions directory 由 `netlify.toml` 自动声明（`netlify/functions`）
4. 点 **Deploy**

### 第 3 步：添加环境变量

Netlify 后台 → **Project configuration → Environment variables** → 添加：

| 变量名 | 必填 | 说明 |
|---|---|---|
| `LLM_API_KEY` | ✅ 必填 | 大模型密钥。DeepSeek 便宜（platform.deepseek.com）；智谱/通义/OpenAI 兼容接口也可 |
| `SEARCH_API_KEY` | 建议填 | Tavily 搜索密钥（tavily.com，每月 1000 次免费）。**不填也能用，但模型只能靠自身知识，不会真抓网页** |
| `LLM_BASE_URL` | 可选 | 默认 `https://api.deepseek.com/v1`（用智谱等要改） |
| `LLM_MODEL` | 可选 | 默认 `deepseek-chat` |

⚠️ **改完环境变量必须重新部署才生效**：
Deploys 页面 → **Trigger deploy → Deploy project**（或直接再 push 一次代码）。

### 第 4 步：自检（这一步能立刻看出问题）

打开：

```
https://<你的站点>/selftest.html
```

- 第一个圆点变绿 = 函数已部署成功
- 第二个圆点变绿 = `LLM_API_KEY` 已生效
- 点第二个按钮 = 发一次真实查询，直接看到返回的 JSON

### 第 5 步：正式使用

打开站点根地址 `https://<你的站点>/`，搜索任意学校/专业。
若返回的是"实时核对"结果（带官方链接与三档结论）即成功；
若仍是"内置参考库估算"，说明函数没生效或密钥没配，回到第 4 步看自检结果。

---

## 各状态码含义（排错速查）

| 现象 | 原因 | 处理 |
|---|---|---|
| 自检页第一个点红 | 函数没部署 | 确认仓库里有 `netlify/functions/kaoyan-search.js`，且用 Git 连接方式部署 |
| `503` + "服务端未配置 LLM_API_KEY" | 环境变量没配或没重新部署 | 加变量后 Trigger deploy |
| `502` + "模型接口返回 4xx" | 密钥无效／额度不足／`LLM_BASE_URL` 与模型不匹配 | 核对密钥与 Base URL 是否同一家 |
| `502` + "调用失败" | 网络超时（国内访问部分海外接口不稳） | 换国内可直连的模型（DeepSeek/智谱） |
| 页面无变化、仍显示"内置参考库估算" | 函数不可用 → 前端**自动静默回退**（设计如此，不会空白） | 按上面逐项排查 |

---

## 备选做法：Netlify CLI（需要本机装 Node.js）

本机当前**没有 Node.js**。若愿意安装，可行：

```powershell
winget install OpenJS.NodeJS.LTS
npm install -g netlify-cli
cd <本文件夹>
netlify login
netlify deploy --prod --dir=.
```

随后同样在后台加环境变量并重新部署。
（用 `netlify deploy` 首次会让你创建/关联站点，按提示操作即可。）

---

## 成本参考

- DeepSeek：按量计费，单次整理约几分钱
- Tavily：每月 1000 次免费额度，够小范围分享
- Netlify：免费额度足够（函数调用有月度上限，个人使用通常够用）

---

## 隐私与安全

- 密钥只写在 Netlify 环境变量里，**随页面分发的 HTML 中不含任何密钥**
- 访客看不到、也无法盗用你的密钥
- 建议给密钥设置用量上限，并定期轮换
