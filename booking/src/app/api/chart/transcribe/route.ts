import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 手書きメモ画像をClaude Visionで読み取り、医学用語を推測補完してテキスト化する。
const PROMPT = `これは日本の接骨院（柔道整復・パーソナルトレーニング）のカルテに手書きされたメモの画像です。
走り書きや略記が多いので、文脈から医学・運動器の専門用語を積極的に推測し、正式名称に補完して書き起こしてください。

方針:
- 日本語（ひらがな・カタカナ・漢字）と英数字を書き起こす。改行・箇条書き・矢印（→）など元の構造は保つ。

英数字の読み取り（特に重要・最優先）:
- アルファベットと数字は1文字ずつ字形をよく観察し、正確に読む。走り書きでも形から判断する。
- 紛らわしい字を取り違えない。代表例:
  ・0(ゼロ) と O/o(オー)、1 と I/l、2 と Z、5 と S、6 と b/G、7 と T、8 と B、9 と g/q、rn と m

大文字・小文字の判定（最重要。文字の高さ＝ベースラインからの比率で見分ける）:
- まず単語の「基準の高さ」をつかむ。手がかり:
  ・小文字の胴体（x-height）＝ a c e m n o r s u v w x z の高さ。
  ・小文字の上の出っぱり（アセンダー）＝ b d f h k l t は x-height より高い。
  ・小文字の下の出っぱり（ディセンダー）＝ g j p q y はベースラインより下に出る。
- 判定の手順:
  1) その字の上端が「周囲の大文字（あれば）やアセンダー」と同じ高さまで届いているか。
  2) 届いていて、かつ下に出っぱりが無ければ大文字の可能性が高い。x-height 程度の低い字は小文字。
  ・まわりより明確に背が高く大きい字 → 大文字（A B C D E … Z）。
  ・まわりと同じくらい低い字 → 小文字（a c e m n o r s u v w x z など）。
  ・形が大文字小文字で同じ字（c o s p u v w x z k j）は「高さ（大きさ）」だけで区別する。x-height なら小文字、アセンダー並みに高ければ大文字。
  ・o/O と 0、l/I/1、s/S と 5 の取り違えに特に注意。
- 書かれたとおりに厳密に再現し、勝手に全部を大文字化・小文字化・単語の先頭だけ大文字化しない。小文字で書かれていれば小文字、大文字で書かれていれば大文字で出す。語の途中の大文字（例: pH, mmHg, R/L）もそのまま。
- 一般的な英単語（squat, deadlift, bear, lunge など）は小文字で書かれることが多い。先頭だけ大文字にする癖を付けない。文頭や固有名詞のときだけ先頭大文字。
- 医療略語は大文字で書かれることが多い（ROM, ACL, PCL, MCL, LCL, OA, RA, SLR, ADL, MMT, RICE, R/L, Th, L1, S1, EMS, HV など）。大きく高く書かれていれば大文字で出力する。
- 1文字だけの大文字（R=右, L=左, M=筋 など）も大文字のまま残す。
- どうしても大小が判別できないときは、医療略語なら大文字、ふつうの英単語なら小文字を既定とする。
- 単位・記号はそのまま正確に：kg, g, cm, mm, %, °, R/L, ×, ÷, +, -, →, ① など。
- 電流の単位「μA（マイクロアンペア＝微弱電流）」は μA と出す。数字の後ろの uA・µA・uA・ｕA などは μA に統一する（例「600uA」→「600μA」）。Hz（周波数）, mA, V も正確に。
- 回数・セット・重量・数式はそのまま（例: 3×10, 10rep, 5set, 20kg, 1RM）。
- 英単語・略語（ROM, ACL, PNF, squat, deadlift など）は綴りと大文字小文字を正確に。

- 略記・省略は正式な医学用語へ推測補完する。例:
  ・「大腿四頭M」「大腿四頭筋M」→「大腿四頭筋」（M/ｍ＝筋）
  ・「ハムスト」→「ハムストリングス」、「腸腰M」→「腸腰筋」、「ROM」→可動域 など文脈で判断
  ・筋(M)・靱帯・腱・関節・骨・神経の部位名、整形外科テスト名、手技・運動種目名を優先して補完
- 専門用語（特に筋・骨・関節・神経・手技・運動器の名称）は、初出時に全角カッコで英語（無ければローマ字）を併記する。例:
  「大腿四頭筋（quadriceps）」「前十字靱帯（ACL）」「スクワット（squat）」「僧帽筋（trapezius）」
- 数値・単位・%・左右（R/L・右/左）・度数はそのまま残す。
- どうしても判読できない箇所のみ ？ と書く（推測できるものは積極的に補完してよい）。

よく使う専門用語・略語（紛らわしい手書きはまずこの中から最も近い語を当てはめ、表記も揃える）:
- 略語: ROM(可動域) / MMT(徒手筋力検査) / SLR / ADL / IAP(腹腔内圧) / ACL・PCL・MCL・LCL(靱帯) / OA(変形性関節症) / RA / RICE / PNF / DNS / EMS / HV(ハイボルト) / MT(マイオパルス) / ASIS・PSIS / Th(胸椎)・C(頸椎)・L(腰椎)・S(仙椎)・L4/L5/S1
- 筋: 大腿四頭筋 / ハムストリングス / 腓腹筋 / ヒラメ筋 / 前脛骨筋 / 腸腰筋 / 大殿筋・中殿筋・小殿筋 / 内転筋 / 広背筋 / 僧帽筋 / 脊柱起立筋 / 腹横筋 / 回旋筋腱板(ローテーターカフ)・棘上筋
- 部位/関節: 肩関節 / 肘関節 / 手関節 / 股関節 / 膝関節 / 足関節 / 頸椎・胸椎・腰椎・骨盤 / 仙腸関節 / 膝蓋骨 / 半月板 / アキレス腱 / 足底腱膜
- 疾患・ケガ: 捻挫 / 肉離れ / 打撲 / 靱帯損傷 / 腱板損傷 / 半月板損傷 / 椎間板ヘルニア / 分離症(腰椎分離症) / 脊柱管狭窄症 / オスグッド / シーバー病 / ジャンパー膝 / シンスプリント / 野球肘 / 野球肩 / テニス肘 / 鵞足炎 / 腸脛靱帯炎
- 所見/評価: 圧痛 / 腫脹 / 熱感 / 可動域制限 / 筋緊張 / 筋出力低下 / 左右差 / アライメント / 代償運動 / 連動性 / 四肢 / 荷重痛
- 手技/トレ: 全身通電 / 微弱電流 / ハイチャージ / 通電 / 鍼灸 / ストレッチ / モビライゼーション / スクワット / デッドリフト / ランジ / ヒップヒンジ / プランク / 体幹 / 腹圧 / セルフケア

出力は補完後の本文テキストのみ（説明・前置き・コードフェンスは一切付けない）。`;

export async function POST(req: NextRequest) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ ok: false, reason: "nokey" }, { status: 500 });
  }

  let dataUrl = "";
  let vocab: string[] = [];
  try {
    const body = (await req.json()) as { image?: string; vocab?: unknown };
    dataUrl = body.image || "";
    if (Array.isArray(body.vocab)) {
      vocab = body.vocab.filter((v): v is string => typeof v === "string" && v.length > 0).slice(0, 300);
    }
  } catch {
    /* noop */
  }
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s.exec(dataUrl.trim());
  if (!m) {
    return NextResponse.json({ ok: false, reason: "noimage" }, { status: 400 });
  }
  const mediaType = m[1];
  const base64 = m[2];

  const model = process.env.SALES_OCR_MODEL || "claude-sonnet-5";

  // 過去に書かれた語彙（端末から送られてくる）を候補語としてプロンプトに差し込む。
  // 似た内容が多いので、紛らわしい手書きはまずこの語彙から当てはめると精度が上がる。
  const vocabBlock = vocab.length
    ? `よく使う語彙（この端末で過去に書かれた語。手書きが紛らわしいときは、まずこの中から最も近い語を優先して当てはめ、表記も揃える。該当しなければ無視してよい。無い語を無理に当てはめない）:\n${vocab.join(" / ")}\n\n`
    : "";
  const fullPrompt = vocabBlock
    ? PROMPT.replace("出力は補完後の本文テキストのみ", vocabBlock + "出力は補完後の本文テキストのみ")
    : PROMPT;

  let text = "";
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        max_tokens: 2000,
        temperature: 0,
        messages: [
          {
            role: "user",
            content: [
              { type: "image", source: { type: "base64", media_type: mediaType, data: base64 } },
              { type: "text", text: fullPrompt },
            ],
          },
        ],
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      return NextResponse.json(
        { ok: false, reason: "api", status: res.status, detail: errText.slice(0, 500) },
        { status: 502 }
      );
    }
    const json = (await res.json()) as { content?: { type: string; text?: string }[] };
    text = (json.content || []).filter((c) => c.type === "text").map((c) => c.text || "").join("");
  } catch (e) {
    return NextResponse.json({ ok: false, reason: "fetch", detail: String(e).slice(0, 300) }, { status: 502 });
  }

  const out = text.trim().replace(/^```[a-z]*\n?/i, "").replace(/```$/i, "").trim();
  if (!out) {
    return NextResponse.json({ ok: false, reason: "empty" }, { status: 502 });
  }
  return NextResponse.json({ ok: true, text: out });
}
