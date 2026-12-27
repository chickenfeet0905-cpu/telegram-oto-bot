const { TelegramClient } = require("telegram");
const { StringSession } = require("telegram/sessions");
const { Api } = require("telegram/tl");
const { MongoClient } = require("mongodb");
const express = require("express");
const http = require("http");
const https = require("https");

const app = express();
app.use(express.json());
const port = process.env.PORT || 10000;

const API_ID = parseInt(process.env.API_ID || "0");
const API_HASH = process.env.API_HASH || "";

let client = null;
let dbClient = null;
let ayarCol = null;

let baglantiDurumu = "GİRİŞ BEKLİYOR";
let girisAsamasi = "NUMARA";
let bekleyenTelefon = "";
let bekleyenHash = "";

let mesajDurumu = "DURDURULDU";
let isimDurumu = "DURDURULDU";
let mesajDongusu = null;
let isimDongusu = null;
let mesajSayaci = 0;
let isimSayaci = 0;
let logKayitlari = ["Telegram Self-Bot başlatıldı..."];

let kayitliAyarlar = {
  sessionStr: "",
  hedefler: "",
  etiket: "",
  hiz: 10,
  mod: "sirali",
  rastgeleSayiMod: "acik",
  mesajlar: "",
  grupIsimleri: "",
  isimHiz: 30,
  mesajAktif: false,
  isimAktif: false
};

function logEkle(m) {
  const s = new Date().toLocaleTimeString("tr-TR", { timeZone: "Europe/Istanbul" });
  logKayitlari.unshift(`[${s}] ${m}`);
  if (logKayitlari.length > 15) logKayitlari.pop();
}

async function mongoHazirla() {
  if (dbClient || !process.env.MONGO_URI) return;
  try {
    dbClient = new MongoClient(process.env.MONGO_URI);
    await dbClient.connect();
    const db = dbClient.db("sorunsuz_tg_kalici");
    ayarCol = db.collection("ayarlar");

    const dbAyar = await ayarCol.findOne({ _id: "genel" });
    if (dbAyar && dbAyar.veri) {
      kayitliAyarlar = { ...kayitliAyarlar, ...dbAyar.veri };
    }
    logEkle("MongoDB kalıcı hafıza bağlandı.");
  } catch (e) {
    logEkle("MongoDB hatası: " + e.message);
  }
}

async function ayarlariKaydet() {
  if (!ayarCol) return;
  try {
    await ayarCol.updateOne({ _id: "genel" }, { $set: { veri: kayitliAyarlar } }, { upsert: true });
  } catch (e) {}
}

function hedefCoz(val) {
  val = val.trim();
  if (/^-?\d+$/.test(val)) return BigInt(val);
  return val;
}

function mesajDongusunuCalistir() {
  const hedefler = kayitliAyarlar.hedefler.split(",").map(x => x.trim()).filter(Boolean);
  const havuz = kayitliAyarlar.mesajlar.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  if (!hedefler.length || !havuz.length) return false;

  if (mesajDongusu) clearInterval(mesajDongusu);
  mesajDurumu = "ÇALIŞIYOR";
  const hiz = Math.max(5, parseInt(kayitliAyarlar.hiz) || 10);

  const gonder = async () => {
    if (baglantiDurumu !== "BAĞLI" || !client) return;
    try {
      const idx = kayitliAyarlar.mod === "rastgele"
        ? Math.floor(Math.random() * havuz.length)
        : mesajSayaci % havuz.length;

      const hamMesaj = kayitliAyarlar.etiket ? `${kayitliAyarlar.etiket} ${havuz[idx]}` : havuz[idx];
      let sonMesaj = hamMesaj;
      let logEk = "";

      if (kayitliAyarlar.rastgeleSayiMod === "acik") {
        const rastgeleSayi = Math.floor(Math.random() * 1000) + 1;
        sonMesaj = `${hamMesaj} #${rastgeleSayi}`;
        logEk = ` (Ek: #${rastgeleSayi})`;
      }

      for (const h of hedefler) {
        await client.sendMessage(hedefCoz(h), { message: sonMesaj });
      }
      mesajSayaci++;
      logEkle(`Tur #${mesajSayaci} gönderildi${logEk}.`);
    } catch (e) {
      if (e.seconds) {
        logEkle(`Telegram FloodWait: ${e.seconds} sn bekleniyor...`);
      } else {
        logEkle("Gönderim Hatası: " + e.message);
      }
    }
  };

  gonder();
  mesajDongusu = setInterval(gonder, hiz * 1000);
  return true;
}

function isimDongusunuCalistir() {
  const hedefler = kayitliAyarlar.hedefler.split(",").map(x => x.trim()).filter(Boolean);
  const isimler = kayitliAyarlar.grupIsimleri.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  if (!hedefler.length || !isimler.length) return false;

  if (isimDongusu) clearInterval(isimDongusu);
  isimDurumu = "ÇALIŞIYOR";
  const hiz = Math.max(15, parseInt(kayitliAyarlar.isimHiz) || 30);

  const degistir = async () => {
    if (baglantiDurumu !== "BAĞLI" || !client) return;
    try {
      const ad = isimler[isimSayaci % isimler.length];
      for (const h of hedefler) {
        const entity = await client.getInputEntity(hedefCoz(h));
        if (entity.className === "InputPeerChannel") {
          await client.invoke(new Api.channels.EditTitle({ channel: entity, title: ad }));
        } else if (entity.className === "InputPeerChat") {
          await client.invoke(new Api.messages.EditChatTitle({ chatId: entity.chatId, title: ad }));
        }
      }
      isimSayaci++;
      logEkle(`Grup adı "${ad}" yapıldı.`);
    } catch (e) {
      logEkle("İsim hatası: " + e.message);
    }
  };

  degistir();
  isimDongusu = setInterval(degistir, hiz * 1000);
  return true;
}

async function botuBaslat() {
  await mongoHazirla();

  if (!API_ID || !API_HASH) {
    baglantiDurumu = "API EKSİK";
    logEkle("HATA: Render Environment kısmına API_ID ve API_HASH ekleyin!");
    return;
  }

  try {
    const stringSession = new StringSession(kayitliAyarlar.sessionStr || "");
    client = new TelegramClient(stringSession, API_ID, API_HASH, {
      connectionRetries: 5
    });

    await client.connect();

    if (await client.checkAuthorization()) {
      baglantiDurumu = "BAĞLI";
      girisAsamasi = "BAGLI";
      const me = await client.getMe();
      logEkle(`Telegram bağlandı: ${me.firstName || "Hesap"}`);

      setTimeout(() => {
        if (kayitliAyarlar.mesajAktif) mesajDongusunuCalistir();
        if (kayitliAyarlar.isimAktif) isimDongusunuCalistir();
      }, 2000);
    } else {
      baglantiDurumu = "GİRİŞ BEKLİYOR";
      girisAsamasi = "NUMARA";
      logEkle("Oturum yok. Panelden telefon numarası ile giriş yapın.");
    }
  } catch (e) {
    baglantiDurumu = "HATA";
    logEkle("Bağlantı hatası: " + e.message);
  }
}

app.get("/ping", (req, res) => res.send("OK"));

app.get("/api/durum", (req, res) => {
  res.json({
    baglantiDurumu, girisAsamasi, mesajDurumu, isimDurumu,
    mesajSayaci, isimSayaci, logKayitlari, kayitliAyarlar
  });
});

app.post("/api/taslak-kaydet", async (req, res) => {
  kayitliAyarlar = { ...kayitliAyarlar, ...req.body };
  await ayarlariKaydet();
  res.json({ ok: true });
});

app.post("/api/kod-gonder", async (req, res) => {
  try {
    if (!client) return res.status(400).json({ hata: "İstemci hazır değil" });
    let tel = (req.body.numara || "").trim();
    if (!tel.startsWith("+")) tel = "+" + tel;
    bekleyenTelefon = tel;

    const sonuc = await client.invoke(
      new Api.auth.SendCode({
        phoneNumber: bekleyenTelefon,
        apiId: API_ID,
        apiHash: API_HASH,
        settings: new Api.CodeSettings({})
      })
    );
    bekleyenHash = sonuc.phoneCodeHash;
    girisAsamasi = "KOD";
    logEkle("Telegram doğrulama kodu gönderildi.");
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ hata: e.message });
  }
});

app.post("/api/kod-dogrula", async (req, res) => {
  try {
    const kod = (req.body.kod || "").trim();
    await client.invoke(
      new Api.auth.SignIn({
        phoneNumber: bekleyenTelefon,
        phoneCodeHash: bekleyenHash,
        phoneCode: kod
      })
    );
    kayitliAyarlar.sessionStr = client.session.save();
    await ayarlariKaydet();
    baglantiDurumu = "BAĞLI";
    girisAsamasi = "BAGLI";
    logEkle("Telegram girişi başarılı ve MongoDB'ye kaydedildi!");
    res.json({ ok: true });
  } catch (e) {
    if (e.errorMessage === "SESSION_PASSWORD_NEEDED") {
      girisAsamasi = "SIFRE";
      logEkle("2 Adımlı Doğrulama şifresi gerekiyor.");
      return res.json({ sifreGerekli: true });
    }
    res.status(400).json({ hata: e.message });
  }
});

app.post("/api/sifre-dogrula", async (req, res) => {
  try {
    const sifre = req.body.sifre || "";
    await client.signInWithPassword(
      { apiId: API_ID, apiHash: API_HASH },
      { password: async () => sifre, onError: (err) => { throw err; } }
    );
    kayitliAyarlar.sessionStr = client.session.save();
    await ayarlariKaydet();
    baglantiDurumu = "BAĞLI";
    girisAsamasi = "BAGLI";
    logEkle("2FA ile giriş başarılı ve kaydedildi!");
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ hata: e.message });
  }
});

app.post("/api/gruplari-cek", async (req, res) => {
  try {
    if (baglantiDurumu !== "BAĞLI") return res.status(400).json({ hata: "Önce bağlanın" });
    const dialogs = await client.getDialogs({ limit: 100 });
    const list = dialogs
      .filter(d => d.isGroup || d.isChannel)
      .map(d => ({
        id: d.id.toString(),
        ad: d.title || "İsimsiz Grup"
      }));
    res.json({ gruplar: list });
  } catch (e) {
    res.status(500).json({ hata: e.message });
  }
});

app.post("/api/mesaj-baslat", async (req, res) => {
  if (baglantiDurumu !== "BAĞLI") return res.status(400).json({ hata: "Bağlı değil" });
  Object.assign(kayitliAyarlar, req.body, { mesajAktif: true });
  if (!mesajDongusunuCalistir()) return res.status(400).json({ hata: "Hedef ve mesaj girin" });
  await ayarlariKaydet();
  res.json({ ok: true });
});

app.post("/api/mesaj-durdur", async (req, res) => {
  if (mesajDongusu) clearInterval(mesajDongusu);
  mesajDurumu = "DURDURULDU";
  kayitliAyarlar.mesajAktif = false;
  await ayarlariKaydet();
  logEkle("Mesaj gönderimi durduruldu.");
  res.json({ ok: true });
});

app.post("/api/isim-baslat", async (req, res) => {
  if (baglantiDurumu !== "BAĞLI") return res.status(400).json({ hata: "Bağlı değil" });
  Object.assign(kayitliAyarlar, req.body, { isimAktif: true });
  if (!isimDongusunuCalistir()) return res.status(400).json({ hata: "Grup ID ve isim girin" });
  await ayarlariKaydet();
  res.json({ ok: true });
});

app.post("/api/isim-durdur", async (req, res) => {
  if (isimDongusu) clearInterval(isimDongusu);
  isimDurumu = "DURDURULDU";
  kayitliAyarlar.isimAktif = false;
  await ayarlariKaydet();
  logEkle("İsim değişimi durduruldu.");
  res.json({ ok: true });
});

app.post("/api/sil", async (req, res) => {
  if (mesajDongusu) clearInterval(mesajDongusu);
  if (isimDongusu) clearInterval(isimDongusu);
  mesajDurumu = "DURDURULDU";
  isimDurumu = "DURDURULDU";
  kayitliAyarlar.mesajAktif = false;
  kayitliAyarlar.isimAktif = false;
  kayitliAyarlar.sessionStr = "";
  await ayarlariKaydet();
  mesajSayaci = 0;
  isimSayaci = 0;
  baglantiDurumu = "GİRİŞ BEKLİYOR";
  girisAsamasi = "NUMARA";
  logEkle("Oturum sıfırlandı...");
  setTimeout(botuBaslat, 1500);
  res.json({ ok: true });
});

const htmlSayfa = `<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>SORUNSUZ TEAM • Telegram Self-Bot</title>
  <style>
    * { box-sizing: border-box; font-family: sans-serif; }
    body { margin: 0; padding: 14px; background: #060b19; color: #e2e8f0; }
    .container { max-width: 500px; margin: 0 auto; background: #0f172a; border: 1px solid #1e293b; border-radius: 18px; padding: 16px; }
    .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #1e293b; padding-bottom: 12px; margin-bottom: 14px; }
    .brand { font-size: 20px; font-weight: 900; color: #38bdf8; }
    .badge { padding: 4px 10px; border-radius: 20px; font-size: 11px; font-weight: bold; }
    .on { background: rgba(56,189,248,0.15); color: #38bdf8; border: 1px solid #38bdf8; }
    .off { background: rgba(244,63,94,0.15); color: #fb7185; border: 1px solid #f43f5e; }
    .card { background: #090e1c; border: 1px solid #1e293b; border-radius: 12px; padding: 12px; margin-bottom: 12px; }
    .title { font-size: 12px; font-weight: bold; color: #38bdf8; margin-bottom: 8px; display: flex; justify-content: space-between; }
    .row { display: flex; gap: 8px; margin-bottom: 8px; }
    .col { flex: 1; }
    label { display: block; font-size: 11px; color: #94a3b8; margin-bottom: 4px; }
    input, textarea, select { width: 100%; background: #070c18; border: 1px solid #1e293b; border-radius: 8px; padding: 10px; color: #fff; font-size: 13px; }
    button { border: none; border-radius: 8px; padding: 10px 12px; font-size: 13px; font-weight: bold; cursor: pointer; }
    .btn-blue { background: #38bdf8; color: #041014; flex: 1; }
    .btn-violet { background: #8b5cf6; color: #fff; flex: 1; }
    .btn-stop { background: #1e293b; color: #cbd5e1; }
    .btn-danger { background: #4c0519; color: #fb7185; }
    .grup-list { display: none; max-height: 180px; overflow-y: auto; margin-top: 8px; }
    .grup-item { display: flex; justify-content: space-between; align-items: center; padding: 6px 0; border-bottom: 1px solid #1e293b; }
    .console { background: #04070f; border: 1px solid #1e293b; border-radius: 8px; padding: 8px; font-family: monospace; font-size: 11px; color: #38bdf8; max-height: 120px; overflow-y: auto; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div class="brand">SORUNSUZ TG BOT</div>
      <div>
        <span id="bBag" class="badge off">BEKLİYOR</span>
        <button class="btn-danger" style="padding:4px 8px; font-size:11px;" onclick="sil()">Sıfırla</button>
      </div>
    </div>

    <div id="bagKart" class="card">
      <div class="title"><span>⚡ Telegram Hesap Bağlantısı</span></div>
      <div id="stepNum" class="row">
        <input type="text" id="telInput" placeholder="+905xxxxxxxxx">
        <button class="btn-blue" style="flex:0 0 auto;" onclick="kodGonder()">Kod Gönder</button>
      </div>
      <div id="stepKod" class="row" style="display:none;">
        <input type="text" id="kodInput" placeholder="Telegram'a gelen 5 haneli kod">
        <button class="btn-blue" style="flex:0 0 auto;" onclick="kodDogrula()">Giriş Yap</button>
      </div>
      <div id="stepSifre" class="row" style="display:none;">
        <input type="password" id="sifreInput" placeholder="2FA Bulut Şifreniz">
        <button class="btn-blue" style="flex:0 0 auto;" onclick="sifreDogrula()">Onayla</button>
      </div>
    </div>

    <div class="card">
      <div class="title">
        <span>🎯 Hedef Gruplar / Kanallar</span>
        <button class="btn-violet" style="padding:4px 8px; font-size:11px; flex:0;" onclick="gruplariCek()">Grupları Çek</button>
      </div>
      <input type="text" id="hedefInput" oninput="anlikKaydet()" placeholder="-1001234567890 veya @grupadi">
      <div id="grupList" class="grup-list"></div>
    </div>

    <div class="card">
      <div class="title"><span>💬 Otomatik Mesaj</span><span id="bMes" class="badge off">DURDURULDU</span></div>
      <div class="row">
        <div class="col"><label>Ön Ek / Etiket</label><input type="text" id="etiketInput" oninput="anlikKaydet()"></div>
        <div class="col"><label>Hız (Sn)</label><input type="number" id="hizInput" oninput="anlikKaydet()" value="10" min="5"></div>
      </div>
      <div class="row">
        <div class="col"><label>Gönderim Modu</label><select id="modInput" onchange="anlikKaydet()"><option value="sirali">Sıralı</option><option value="rastgele">Rastgele</option></select></div>
        <div class="col"><label>Rastgele Sayı (#1-1000)</label><select id="sayiModInput" onchange="anlikKaydet()"><option value="acik">Açık (#1-1000)</option><option value="kapali">Kapalı</option></select></div>
      </div>
      <label>Mesaj Havuzu (Her satıra bir mesaj)</label>
      <textarea id="mesajInput" oninput="anlikKaydet()" rows="3"></textarea>
      <div class="row" style="margin-top:8px;">
        <button class="btn-blue" onclick="mesajBaslat()">▶ Başlat</button>
        <button class="btn-stop" onclick="mesajDurdur()">Durdur</button>
      </div>
    </div>

    <div class="card">
      <div class="title"><span>✏️ Otomatik Grup Adı</span><span id="bIsm" class="badge off">DURDURULDU</span></div>
      <div class="row">
        <div class="col" style="flex:2;"><label>Grup İsimleri</label><textarea id="isimInput" oninput="anlikKaydet()" rows="2"></textarea></div>
        <div class="col"><label>Süre (Sn)</label><input type="number" id="isimHizInput" oninput="anlikKaydet()" value="30" min="15"></div>
      </div>
      <div class="row">
        <button class="btn-violet" onclick="isimBaslat()">▶ Başlat</button>
        <button class="btn-stop" onclick="isimDurdur()">Durdur</button>
      </div>
    </div>

    <div class="console" id="consoleBox">Sistem hazır...</div>
    <div style="display:flex; justify-content:space-between; font-size:12px; color:#94a3b8; margin-top:6px;">
      <span>Mesaj Turu: <b id="sMes">0</b></span>
      <span>İsim Değişimi: <b id="sIsm">0</b></span>
    </div>
  </div>

  <script>
    let doldu = false;
    let timer = null;

    function anlikKaydet() {
      const v = {
        hedefler: document.getElementById("hedefInput").value,
        etiket: document.getElementById("etiketInput").value,
        hiz: document.getElementById("hizInput").value,
        mod: document.getElementById("modInput").value,
        rastgeleSayiMod: document.getElementById("sayiModInput").value,
        mesajlar: document.getElementById("mesajInput").value,
        grupIsimleri: document.getElementById("isimInput").value,
        isimHiz: document.getElementById("isimHizInput").value
      };
      clearTimeout(timer);
      timer = setTimeout(function() {
        fetch("/api/taslak-kaydet", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify(v) }).catch(function(){});
      }, 800);
    }

    async function guncelle() {
      try {
        const res = await fetch("/api/durum");
        const d = await res.json();
        if (d.kayitliAyarlar && !doldu) {
          doldu = true;
          document.getElementById("hedefInput").value = d.kayitliAyarlar.hedefler || "";
          document.getElementById("etiketInput").value = d.kayitliAyarlar.etiket || "";
          document.getElementById("hizInput").value = d.kayitliAyarlar.hiz || 10;
          document.getElementById("modInput").value = d.kayitliAyarlar.mod || "sirali";
          document.getElementById("sayiModInput").value = d.kayitliAyarlar.rastgeleSayiMod || "acik";
          document.getElementById("mesajInput").value = d.kayitliAyarlar.mesajlar || "";
          document.getElementById("isimInput").value = d.kayitliAyarlar.grupIsimleri || "";
          document.getElementById("isimHizInput").value = d.kayitliAyarlar.isimHiz || 30;
        }
        const bBag = document.getElementById("bBag");
        bBag.textContent = d.baglantiDurumu;
        bBag.className = "badge " + (d.baglantiDurumu === "BAĞLI" ? "on" : "off");

        document.getElementById("bagKart").style.display = d.baglantiDurumu === "BAĞLI" ? "none" : "block";
        document.getElementById("stepNum").style.display = d.girisAsamasi === "NUMARA" ? "flex" : "none";
        document.getElementById("stepKod").style.display = d.girisAsamasi === "KOD" ? "flex" : "none";
        document.getElementById("stepSifre").style.display = d.girisAsamasi === "SIFRE" ? "flex" : "none";

        const bMes = document.getElementById("bMes");
        bMes.textContent = d.mesajDurumu;
        bMes.className = "badge " + (d.mesajDurumu === "ÇALIŞIYOR" ? "on" : "off");

        const bIsm = document.getElementById("bIsm");
        bIsm.textContent = d.isimDurumu;
        bIsm.className = "badge " + (d.isimDurumu === "ÇALIŞIYOR" ? "on" : "off");

        document.getElementById("sMes").textContent = d.mesajSayaci;
        document.getElementById("sIsm").textContent = d.isimSayaci;

        if (d.logKayitlari) document.getElementById("consoleBox").innerHTML = d.logKayitlari.join("<br>");
      } catch (e) {}
    }

    async function kodGonder() {
      const res = await fetch("/api/kod-gonder", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({ numara: document.getElementById("telInput").value }) });
      const d = await res.json();
      if (d.hata) alert(d.hata); else guncelle();
    }

    async function kodDogrula() {
      const res = await fetch("/api/kod-dogrula", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({ kod: document.getElementById("kodInput").value }) });
      const d = await res.json();
      if (d.hata) alert(d.hata); else guncelle();
    }

    async function sifreDogrula() {
      const res = await fetch("/api/sifre-dogrula", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({ sifre: document.getElementById("sifreInput").value }) });
      const d = await res.json();
      if (d.hata) alert(d.hata); else guncelle();
    }

    async function gruplariCek() {
      const res = await fetch("/api/gruplari-cek", { method: "POST" });
      const d = await res.json();
      if (d.hata) return alert(d.hata);
      const list = document.getElementById("grupList");
      list.style.display = "block";
      list.innerHTML = "";
      d.gruplar.forEach(function(g) {
        const div = document.createElement("div");
        div.className = "grup-item";
        div.innerHTML = "<div><b>" + g.ad + "</b><br><small>" + g.id + "</small></div>";
        const btn = document.createElement("button");
        btn.className = "btn-blue";
        btn.style.cssText = "flex:0;padding:4px 8px;";
        btn.textContent = "+ Ekle";
        btn.onclick = function() { ekle(g.id); };
        div.appendChild(btn);
        list.appendChild(div);
      });
    }

    function ekle(id) {
      const inp = document.getElementById("hedefInput");
      const arr = inp.value.split(",").map(function(x) { return x.trim(); }).filter(Boolean);
      if (!arr.includes(id)) {
        arr.push(id);
        inp.value = arr.join(", ");
        anlikKaydet();
      }
    }

    async function mesajBaslat() {
      anlikKaydet();
      const res = await fetch("/api/mesaj-baslat", {
        method: "POST", headers: {"Content-Type":"application/json"},
        body: JSON.stringify({
          etiket: document.getElementById("etiketInput").value,
          hiz: document.getElementById("hizInput").value,
          mod: document.getElementById("modInput").value,
          rastgeleSayiMod: document.getElementById("sayiModInput").value,
          hedefler: document.getElementById("hedefInput").value,
          mesajlar: document.getElementById("mesajInput").value
        })
      });
      const d = await res.json();
      if (d.hata) alert(d.hata); else guncelle();
    }

    async function mesajDurdur() { await fetch("/api/mesaj-durdur", { method: "POST" }); guncelle(); }

    async function isimBaslat() {
      anlikKaydet();
      const res = await fetch("/api/isim-baslat", {
        method: "POST", headers: {"Content-Type":"application/json"},
        body: JSON.stringify({
          hedefler: document.getElementById("hedefInput").value,
          grupIsimleri: document.getElementById("isimInput").value,
          isimHiz: document.getElementById("isimHizInput").value
        })
      });
      const d = await res.json();
      if (d.hata) alert(d.hata); else guncelle();
    }

    async function isimDurdur() { await fetch("/api/isim-durdur", { method: "POST" }); guncelle(); }

    async function sil() {
      if (!confirm("Telegram oturumu sıfırlanacak?")) return;
      await fetch("/api/sil", { method: "POST" });
      document.getElementById("grupList").style.display = "none";
      guncelle();
    }

    setInterval(guncelle, 2000);
    guncelle();
  </script>
</body>
</html>`;

app.get("/", (req, res) => {
  res.send(htmlSayfa);
});

app.listen(port, () => {
  console.log("SORUNSUZ TG BOT aktif: " + port);
  const u = process.env.RENDER_EXTERNAL_URL;
  if (u) setInterval(() => { (u.startsWith("https") ? https : http).get(`${u}/ping`, ()=>{}).on("error", ()=>{}); }, 240000);
});

botuBaslat();
