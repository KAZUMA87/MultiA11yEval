import fs from "fs";
import path from "path";
import puppeteer from "puppeteer";
import sharp from "sharp";
import fetch from "node-fetch";

const urls = [
  "https://www.metro.tokyo.lg.jp/",
  "https://www.cao.go.jp/",
  "https://www.digital.go.jp/",
  "https://www.riken.jp/",
  "https://www.kokusen.go.jp/",
  "https://www.mof.go.jp/",
  "https://www.pref.saitama.lg.jp/",
  "https://www.gov.uk/",
  "https://www.usa.gov/",
  "https://www.u-tokyo.ac.jp/ja/index.html",
  "https://jr-central.co.jp/",
  "https://www.westjr.co.jp/",
  "https://www.ncc.go.jp/jp/index.html",
  "https://www.bk.mufg.jp/index.html",
  "https://www.post.japanpost.jp/index.html",
  "https://www.ntt-east.co.jp/",
  "https://www.rakuten.co.jp/",
  "https://www.amazon.co.jp/",
  //"https://shopping.yahoo.co.jp/",
  "https://www.mizuhobank.co.jp/index.html"
];

const outputBase = "./results";

// ---------- robots.txt ----------
async function fetchRobotsTxt(baseUrl) {
  try {
    const u = new URL(baseUrl);
    const robotsUrl = `${u.origin}/robots.txt`;
    const res = await fetch(robotsUrl);
    if (!res.ok) return { rules: { allow: [], disallow: [] }, raw: "" };
    const txt = await res.text();
    return { rules: parseRobotsTxt(txt), raw: txt };
  } catch {
    return { rules: { allow: [], disallow: [] }, raw: "" };
  }
}

function parseRobotsTxt(txt) {
  const lines = txt.split(/\r?\n/).map(l => l.trim());
  let userAgentStar = false;
  const disallow = [];
  const allow = [];
  for (const line of lines) {
    if (line.toLowerCase().startsWith("user-agent:")) {
      const ua = line.split(":")[1].trim();
      userAgentStar = (ua === "*" || ua === '"*"');
    } else if (userAgentStar && line.toLowerCase().startsWith("disallow:")) {
      const rule = line.split(":")[1].trim();
      if (rule) disallow.push(rule);
    } else if (userAgentStar && line.toLowerCase().startsWith("allow:")) {
      const rule = line.split(":")[1].trim();
      if (rule) allow.push(rule);
    }
  }
  return { disallow, allow };
}

function isUrlAllowed(url, rules) {
  if (!rules) return true;
  const { allow, disallow } = rules;
  const u = new URL(url);
  const path = u.pathname;

  if (allow.some(a => path === a || path.startsWith(a))) return true;
  if (disallow.some(d => path === d || path.startsWith(d))) return false;
  return true;
}

// ---------- コントラスト ----------
function luminance(r, g, b) {
  const a = [r, g, b].map(v => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return a[0] * 0.2126 + a[1] * 0.7152 + a[2] * 0.0722;
}
function contrast(rgb1, rgb2) {
  const L1 = luminance(rgb1[0], rgb1[1], rgb1[2]);
  const L2 = luminance(rgb2[0], rgb2[1], rgb2[2]);
  return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
}

async function analyzeImageContrast(src, baseUrl) {
  try {
    if (!src) return null;
    let url = src;
    if (!/^https?:/i.test(url)) {
      const u = new URL(baseUrl);
      url = new URL(src, u.origin).toString();
    }

    const res = await fetch(url);
    if (!res.ok) return { src, error: `HTTP ${res.status}` };

    const arrayBuffer = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const stats = await sharp(buffer).stats();
    const dominant = stats.dominant;
    const rgb = [dominant.r, dominant.g, dominant.b];

    return {
      src,
      dominant: rgb,
      contrastWithWhite: Number(contrast(rgb, [255, 255, 255]).toFixed(2)),
      contrastWithBlack: Number(contrast(rgb, [0, 0, 0]).toFixed(2))
    };
  } catch (err) {
    return { src, error: err.message };
  }
}

// ---------- ページスクロール ----------
async function autoScroll(page) {
  await page.evaluate(async () => {
    await new Promise((resolve) => {
      let totalHeight = 0;
      const distance = 600;
      const timer = setInterval(() => {
        const scrollHeight = document.body.scrollHeight;
        window.scrollBy(0, distance);
        totalHeight += distance;
        if (totalHeight >= scrollHeight) {
          clearInterval(timer);
          resolve();
        }
      }, 150);
    });
  });
}

// ---------- メイン ----------
(async () => {
  const browser = await puppeteer.launch({
    headless: true,
    defaultViewport: { width: 1280, height: 800 },
    args: ["--no-sandbox", "--disable-setuid-sandbox"]
  });

  for (const url of urls) {
    console.log(`処理中: ${url}`);
    const { rules, raw } = await fetchRobotsTxt(url);
    const safeName = url.replace(/[^a-z0-9]/gi, "_").toLowerCase();
    const outputDir = path.join(outputBase, safeName);
    if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(path.join(outputDir, "robots.txt"), raw, "utf-8");

    if (!isUrlAllowed(url, rules)) {
      console.log(`robots.txt により禁止: ${url}`);
      continue;
    }

    const page = await browser.newPage();
    await page.setUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/128 Safari/537.36 A11yResearchBot/1.0"
    );

    try {
      await page.goto(url, { waitUntil: ["domcontentloaded", "networkidle2"], timeout: 60000 });
      await page.waitForSelector("body", { timeout: 15000 });
      await autoScroll(page);
    } catch (err) {
      console.error(`ページ遷移失敗: ${url} → ${err.message}`);
      continue;
    }

    // HTML保存
    const html = await page.content();
    fs.writeFileSync(path.join(outputDir, "page.html"), html, "utf-8");

    // CSS保存
    try {
      const styles = await page.evaluate(() => {
        let cssTexts = [];
        for (const sheet of document.styleSheets) {
          try {
            if (sheet.cssRules) {
              for (const rule of sheet.cssRules) {
                cssTexts.push(rule.cssText);
              }
            }
          } catch {}
        }
        return cssTexts.join("\n");
      });
      fs.writeFileSync(path.join(outputDir, "styles.css"), styles, "utf-8");
    } catch {}

    // スクショ
    await page.screenshot({ path: path.join(outputDir, "screenshot.png"), fullPage: true });

    // 画像収集
    const images = await page.evaluate(() => {
      return [...document.querySelectorAll("img")].map(img => ({
        src: img.getAttribute("src"),
        alt: img.getAttribute("alt") || "",
        role: img.getAttribute("role") || "",
        ariaHidden: img.getAttribute("aria-hidden") || "",
        width: img.width,
        height: img.height
      }));
    });
    fs.writeFileSync(path.join(outputDir, "images.json"), JSON.stringify(images, null, 2));

    // 画像コントラスト
    const imageContrasts = [];
    for (const img of images) {
      const c = await analyzeImageContrast(img.src, url);
      if (c) imageContrasts.push(c);
    }

    // フォーカス順序
    const focusOrder = await page.evaluate(() => {
      const focusables = Array.from(document.querySelectorAll("a, button, input, select, textarea, [tabindex]"))
        .filter(el => !el.disabled && el.tabIndex >= 0);
      return focusables.map((el, i) => {
        const rect = el.getBoundingClientRect();
        return {
          index: i + 1,
          tag: el.tagName.toLowerCase(),
          text: (el.innerText || "").trim(),
          href: el.getAttribute("href"),
          role: el.getAttribute("role"),
          ariaLabel: el.getAttribute("aria-label"),
          tabindex: el.getAttribute("tabindex"),
          rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
        };
      });
    });

    // テキスト色・背景色
    const textColors = await page.evaluate(() => {
      function getBgColor(el) {
        const style = window.getComputedStyle(el);
        if (style.backgroundImage && style.backgroundImage !== "none") {
          return "needs_review";
        }
        const bg = style.backgroundColor;
        if (bg && bg !== "rgba(0,0,0,0)" && bg !== "transparent") return bg;
        if (el.parentElement) return getBgColor(el.parentElement);
        return "rgb(255,255,255)";
      }
      const elements = Array.from(document.querySelectorAll("body *")).filter(el => {
        const style = window.getComputedStyle(el);
        return (el.innerText || "").trim().length > 0 && style.color && el.childElementCount === 0;
      });
      return elements.map(el => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return {
          text: (el.innerText || "").trim(),
          color: style.color,
          backgroundColor: getBgColor(el),
          fontSize: style.fontSize,
          fontWeight: style.fontWeight,
          rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
        };
      });
    });

    // フォーカス時スタイル
    const focusStyles = await page.evaluate(() => {
      const results = [];
      const focusables = Array.from(document.querySelectorAll("a, button, input, select, textarea, [tabindex]"))
        .filter(el => !el.disabled && el.tabIndex >= 0);
      focusables.forEach(el => {
        el.focus();
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        results.push({
          tag: el.tagName.toLowerCase(),
          text: (el.innerText || "").trim(),
          outline: style.outline,
          border: style.border,
          boxShadow: style.boxShadow,
          backgroundColor: style.backgroundColor,
          rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
        });
        el.blur();
      });
      return results;
    });

    // メディア
    const media = await page.evaluate(() => {
      return Array.from(document.querySelectorAll("video, audio, iframe")).map(el => {
        const track = el.querySelector("track");
        return {
          tag: el.tagName.toLowerCase(),
          src: el.getAttribute("src"),
          hasTrack: !!track,
          ariaLabel: el.getAttribute("aria-label") || "",
          title: el.getAttribute("title") || ""
        };
      });
    });

    // スキップリンク
    const skipLinks = await page.evaluate(() => {
      return [...document.querySelectorAll("a[href^='#']")]
        .filter(a => {
          const txt = (a.innerText || "").trim();
          return /skip|スキップ|本文へ|本文にスキップ|コンテンツへ|コンテンツにスキップ/i.test(txt);
        })
        .map(a => {
          const style = window.getComputedStyle(a);
          return {
            text: (a.innerText || "").trim(),
            href: a.getAttribute("href") || "",
            visible: style.display !== "none" && style.visibility !== "hidden"
          };
        });
    });

    // ズーム
    await page.setViewport({ width: 1280, height: 800 });
    await page.evaluate(() => (document.body.style.zoom = "200%"));
    await page.screenshot({ path: path.join(outputDir, "zoom-200.png"), fullPage: true });
    const zoomCheck = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth
    }));

    // ---- リフロー (320px幅 + モバイルUAでリロード) ----
    await page.setUserAgent(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1 A11yResearchBot/1.0"
    );
    await page.setViewport({ width: 320, height: 640 });
    await page.setCacheEnabled(false);
    // reloadではなくgotoを使用
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });

    // 安定化待ち & スクショ
    await new Promise(r => setTimeout(r, 2000));
    try{
      await page.screenshot({ path: path.join(outputDir, "reflow-320.png"), fullPage: true });
    }
    catch(err){
      console.error(`スクショ失敗: ${url} → ${err.message}`);
    }

      // 実際に“横にスクロールできるか”＋“画面内のフロー要素の最大幅”で判定
      const reflowCheck = await page.evaluate(() => {
      const docEl = document.documentElement;
      const body = document.body;
      const viewportWidth = window.innerWidth;

      // 1) 実際に横スクロールできるか
      window.scrollTo({ left: 0, top: 0 });
      const before = window.scrollX;
      window.scrollTo({ left: 100000, top: 0 });
      const after = window.scrollX;
      const canScrollX = after > before + 1;

      // 2) 画面内に見えている“フロー要素”の最大幅（absolute/fixedや画面外は除外）
      const candidateRoot = document.querySelector("main,[role='main'],#main") || body;
      let widestInFlow = 0;
      let widestInFlowSelector = "";
      const els = candidateRoot.querySelectorAll("*");
      for (const el of els) {
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        if (cs.position === "fixed" || cs.position === "absolute") continue; // off-canvas系は除外
        const r = el.getBoundingClientRect();
        // 画面内に少しでも見えている要素のみ
        if (r.width > 0 && r.right > 0 && r.left < viewportWidth) {
          const effWidth = Math.min(r.right, viewportWidth) - Math.max(r.left, 0);
          if (effWidth > widestInFlow) {
            widestInFlow = effWidth;
            widestInFlowSelector = el.tagName.toLowerCase() + (el.id ? "#" + el.id : "");
          }
        }
      }

      // 3) 補助情報（従来値も残す）
      const scrollWidth = docEl.scrollWidth;
      const clientWidth = docEl.clientWidth;
      const rootOverflowX = getComputedStyle(docEl).overflowX;
      const bodyOverflowX = getComputedStyle(body).overflowX;

      // 4) 最終判定：
      //    - 実際に横スクロールできる（canScrollX）
      //    かつ
      //    - 画面内のフロー要素がビューポート幅を超えている（widestInFlow > viewportWidth + 2）
      //    → fail（overflow=true）
      const overflow = canScrollX && (widestInFlow > viewportWidth + 2);

      return {
        viewportWidth,
        scrollWidth,
        clientWidth,
        canScrollX,
        widestInFlow,
        widestInFlowSelector,
        rootOverflowX,
        bodyOverflowX,
        overflow
      };
    });

    // 構文・ARIAチェック
    const ariaIssues = await page.evaluate(() => {
      const issues = [];
      const roles = ["button", "link", "main", "navigation", "banner", "contentinfo"];
      document.querySelectorAll("[role]").forEach(el => {
        const r = el.getAttribute("role");
        if (roles.indexOf(r) === -1) issues.push(`未知のrole: ${r}`);
      });
      return issues;
    });
    const htmlIssues = await page.evaluate(() => {
      const ids = [...document.querySelectorAll("[id]")].map(el => el.id);
      const dup = ids.filter((id, i, arr) => arr.indexOf(id) !== i);
      return dup.length ? dup : [];
    });

    // 読みやすさ
    const readability = await page.evaluate(() => {
      const text = document.body.innerText || "";
      const sentences = text.split(/[。．\n]/).filter(s => s.trim().length > 0);
      const avgLen = sentences.reduce((a, b) => a + b.length, 0) / sentences.length || 0;
      const kanjiCount = (text.match(/[\u4e00-\u9faf]/g) || []).length;
      const kanjiRate = text.length ? (kanjiCount / text.length) * 100 : 0;
      return { avgSentenceLength: avgLen.toFixed(1), kanjiRate: kanjiRate.toFixed(1) };
    });

    // === 新規チェック ===

    // 1.3.1 情報及び関係性 + 1.3.5 入力目的の特定
    const relationIssues = await page.evaluate(() => {
      const issues = [];
      document.querySelectorAll("input, textarea, select").forEach(el => {
        const tag = el.tagName.toLowerCase();

        // --- 1.3.1 ラベル関連チェック ---
        const id = el.id;
        const hasWrapperLabel = !!el.closest("label");
        if (!id) {
          if (!hasWrapperLabel) {
            issues.push(`id未設定かつ<label>なし: <${tag}>`);
          }
        } else {
          const label = document.querySelector(`label[for="${id}"]`);
          if (!label && !hasWrapperLabel) {
            issues.push(`labelと関連付けなし: id=${id}`);
          }
        }

        // --- 1.3.5 autocomplete チェック ---
        // type=text, email, tel, url, password, search などが対象
        const type = el.getAttribute("type") || "";
        const needAutocomplete =
          tag === "input" &&
          ["text", "email", "tel", "url", "password"].includes(type);

        if (needAutocomplete && !el.hasAttribute("autocomplete")) {
          issues.push(`autocomplete未設定: <input type="${type}">`);
        }
      });

      // --- テーブルヘッダのチェック ---
      document.querySelectorAll("table").forEach(table => {
        table.querySelectorAll("th").forEach(th => {
          const hasScope = th.hasAttribute("scope");
          const hasId = th.id;
          if (!hasScope && !hasId) {
            issues.push(`thにscope/id無し: ${th.innerText.trim()}`);
          }
        });
      });

      return issues;
    });



    // 1.3.3 感覚的特徴
    const sensoryIssues = await page.evaluate(() => {
      const issues = [];
      document.querySelectorAll("button, a, [role='button']").forEach(el => {
        const txt = (el.innerText || "").trim();
        const aria = el.getAttribute("aria-label");
        const title = el.getAttribute("title");
        if (!txt && !aria && !title) {
          issues.push(`テキスト/代替ラベルなし: <${el.tagName.toLowerCase()}>`);
        }
      });
      return issues;
    });

    // 1.4.3/1.4.11 コントラスト追加チェック
    const contrastIssues = [];
    focusStyles.forEach(fs => {
      if (!fs.outline && !fs.border && !fs.boxShadow) {
        contrastIssues.push(`フォーカス可視性なし: ${fs.tag} ${fs.text}`);
      }
    });

    // 2.4.4 リンクの目的
    const linkIssues = await page.evaluate(() => {
      const issues = [];
      const badPhrases = ["ここをクリック", "詳細はこちら", "more", "click here"];
      const seen = {};
      document.querySelectorAll("a[href]").forEach(a => {
        const txt = (a.innerText || "").trim();
        const href = a.getAttribute("href") || "";
        if (badPhrases.some(p => txt.includes(p))) {
          issues.push(`リンクテキスト不明確: "${txt}" (${href})`);
        }
        if (seen[href] && seen[href] === txt) {
          issues.push(`同一リンク先で重複テキスト: "${txt}" → ${href}`);
        }
        seen[href] = txt;
      });
      return issues;
    });

    // 2.4.6 見出し構造
    const headingIssues = await page.evaluate(() => {
      const issues = [];
      const hs = Array.from(document.querySelectorAll("h1,h2,h3,h4,h5,h6")).map(h => ({
        level: parseInt(h.tagName.substring(1), 10),
        text: (h.innerText || "").trim()
      }));
      for (let i = 1; i < hs.length; i++) {
        if (hs[i].level > hs[i - 1].level + 1) {
          issues.push(`見出し飛び級: ${hs[i - 1].text} → ${hs[i].text}`);
        }
      }
      return issues;
    });

    // ヘルプリンク検出
    const helpLinks = await page.evaluate(() => {
      const results = [];
      const keywords = /(お問い合わせ|問合せ|ヘルプ|サポート|FAQ|よくある質問|contact|support|help)/i;

      document.querySelectorAll("a, button").forEach(el => {
        const txt = (el.innerText || "").trim();
        const href = el.getAttribute("href") || "";
        if (keywords.test(txt) || keywords.test(href)) {
          results.push({
            text: txt,
            href,
            role: el.getAttribute("role") || "",
            ariaLabel: el.getAttribute("aria-label") || ""
          });
        }
        if (href.startsWith("tel:")) {
          results.push({
            text: txt || "電話リンク",
            href,
            role: el.getAttribute("role") || "",
            ariaLabel: el.getAttribute("aria-label") || ""
          });
        }
      });
      return results;
    });

    //複数手段の提供
    const navigationFeatures = await page.evaluate(() => {
      const features = {
        hasSearch: !!document.querySelector("form input[type='search'], input[aria-label*='検索']"),
        hasSitemap: !!document.querySelector("a[href*='sitemap'], a[href*='サイトマップ']"),
        hasBreadcrumb: !!document.querySelector("nav.breadcrumb, .breadcrumb, [aria-label='breadcrumb']"),
        hasGlobalNav: !!document.querySelector("nav, [role='navigation']")
      };
      return features;
    });



    // 3.3.7 冗長な入力
    const formIssues = await page.evaluate(() => {
      const issues = [];
      const names = {};
      document.querySelectorAll("input, select, textarea").forEach(el => {
        const name = el.getAttribute("name") || el.id || el.getAttribute("aria-labelledby");
        if (!name) return;

        // ラジオボタンやチェックボックスは同名OK
        if (el.type === "radio" || el.type === "checkbox") return;

        if (names[name]) {
          issues.push(`重複する入力欄: ${name}`);
        }
        names[name] = true;
      });
      return issues;
    });


    // analysis.json
    const analysis = {
      pageTitle: await page.title(),
      timestamp: new Date().toISOString(),
      images,
      focusOrder,
      textColors,
      focusStyles,
      media,
      skipLinks,
      zoomCheck,
      reflowCheck,
      imageContrasts,
      ariaIssues,
      htmlIssues,
      readability,
      relationIssues,
      sensoryIssues,
      contrastIssues,
      linkIssues,
      headingIssues,
      helpLinks,
      navigationFeatures,
      formIssues
    };
    fs.writeFileSync(path.join(outputDir, "analysis.json"), JSON.stringify(analysis, null, 2));

    await page.close();
    console.log(`完了: ${url} → ${outputDir}`);
  }

  await browser.close();
})();
