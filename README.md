# Atölye3D

Yapay zekâ ajanlarıyla (Claude, Codex, Antigravity) birlikte parametrik 3D parça ve mekanizma tasarlamak için canlı
bir atölye. Tasarımlar [Sculta](https://github.com/wrong-nebula/sculta) betikleridir; tarayıcıdaki görüntüleyici
iki modla çalışır:

- **Sahne**: ajanın tuvali. Ajan her cevabı tek bir sayfa olarak kurar: canlı 3D görünümler, dizilmiş formüllü
  metin, tablo, grafik, parametre kaydırıcıları, seçim düğmeleri, serbest HTML. Sahneler saklanır, ← → ile gezilir.
- **Keşfet**: senin tezgâhın. Projeler ve tasarımlar arasında geçersin, eski sürümleri açarsın, ölçersin, kesit
  alırsın, işaretlersin, yan yana karşılaştırırsın. Sohbete gerek yoktur.

İkisini üç düğme bağlar: **Keşfet'te aç** (sahnedeki görünümü tezgâhına al), **📌 Sahneye iğnele** (tezgâhtaki
düzeni sahne yap), **✉ Ajana gönder** (seçimini, ölçülerini, işaretlerini ve notunu ajana ilet).

```
atolye.py                  komut satırı: ajanların (ve senin) tek kapısı
skills/atolye3d/           ajan becerisi (SKILL.md + sahne başvurusu)
studio/server.py           izleyici + derleyici + görüntüleyici sunucusu + araçlar (/api/tool, /mcp)
studio/workspace.py        projeler, sahneler, gelen kutusu
studio/viewer/             three.js görüntüleyici (viewer.js) ve kabuk (ui.js)
examples/                  örnek proje (motor braketi ve montajı)
projects/                  yeni projelerin varsayılan yeri (git'e girmez, her biri kendi deposu)
build/                     derleme çıktıları: GLB, STEP, küçük resimler, ekran görüntüleri (git'e girmez)
plugin.json, .claude-plugin/, .codex-plugin/   eklenti tanımları
```

Yalnız Python 3 standart kütüphanesi ve Sculta gerekir. three.js ve KaTeX tarayıcıda jsdelivr'den yüklenir.
FreeCAD isteğe bağlıdır.

## Başlatma

```powershell
python atolye.py open
```

Sunucuyu (http://127.0.0.1:8770/) açar ve görüntüleyiciyi tarayıcıda gösterir. Ajan ilk komutunu çalıştırdığında
sunucu kendiliğinden de açılır. `python atolye.py doctor` kurulumu denetler, `python atolye.py stop` durdurur.

Sculta yolu: `sculta` PATH'te değilse `studio/config.local.json` içine `{"sculta_exe": "C:/.../sculta.exe"}` yaz
ya da `SCULTA_EXE` ortam değişkenini ayarla. FreeCAD kendiliğinden bulunur; bulunamazsa aynı dosyaya
`"freecad_exe"` yaz.

## Projeler

Proje, içinde `atolye3d.json` olan herhangi bir klasördür:

```
proje/
  atolye3d.json            kimlik, ad, kaynaklar
  designs/<ad>.sculta      tasarım (tek gerçek kaynak, git'te)
  designs/<ad>.notes.json  noktaya bırakılan notlar ve ajanın yanıtları
  .atolye/scenes/*.json    sahne geçmişi
  .atolye/inbox.json       "Ajana gönder" ile gidenler
```

- `python atolye.py new "Ad"` çalışma alanında (`projects/`) git'li yeni bir proje açar. Arayüzde sol üstteki ＋ aynı
  işi yapar.
- `python atolye.py init <klasör>` var olan bir klasörü proje olarak kaydeder.
- `python atolye.py forget <proje>` listeden çıkarır (klasör silinmez).

`atolye3d.json` içindeki `sources` başka kaynakları da tanımlar: hazır GLB dosyaları ya da kendi derleme komutun.

```json
{ "id": "ornek", "name": "Örnek", "sources": [
  { "glob": "designs/*.sculta" },
  { "glob": "models/*.glb" },
  { "glob": "cad/*.py", "command": "python {src} {out}" }
] }
```

## Keşfet'te neler var

| | |
|---|---|
| Kitaplık | Solda bütün projeler ve tasarımları küçük resimleriyle. Tıkla, açılır. Üstteki kutu süzer, **Ctrl+K** her yerden hızlı geçiştir (tasarım, sahne, komut). |
| Sürümler | Sağ panelde tasarımın git geçmişi. Tıklayınca o sürüm açılır, ⇄ turuncu hayalet olarak bindirir, ＋ rafa ekler. |
| Karşılaştırma rafı | En çok 4 tasarım ya da sürüm. **Yan yana aç** hepsini aynı anda gösterir; aynı tasarımın sürümleriyse kameralar eşitlenir. |
| Canlı yenileme | `.sculta` kaydedilince ~1 s içinde derlenir, kamera yerinden oynamadan yeniden yüklenir. Hata olursa son sağlam model kalır. |
| Çoklu görünüm | ▢ ◫ ⊞ ile 1, 2 ya da 4 görünüm; ⛓ kameraları eşitler. |
| Seç (S) ve Ölç (M) | Filtre Otomatik / Yüzey / Kenar / Nokta / Parça. Nokta-nokta, paralel yüzeyler, açılar, delik eksenleri arası, çap. |
| ✎ İşaretle (I) / L | Modelin üstüne çizerek göster; her çizim numaralı bir işaret olur (✎1, ✎2 …). |
| Not (N) | Noktaya tıkla, yaz. |
| Kesit, patlatma, parça renkleri, X-ray, render | Araç çubuğunda. |
| 🎬 Hareket | Betikteki sayısal bir parametreyi tarayarak hareket gösterir. `# @anim open_deg 0 90 2.5s ease-in-out` hazır düğme olur. |
| STEP ve FreeCAD | **STEP** dosyayı indirir, **FreeCAD'de aç** aynı dosyayı FreeCAD'de açar. Düz yüzler, delikler ve koniler gerçek CAD yüzeyi olarak çıkar; küre ve yuvarlatmalar küçük düzlemlere bölünür. |
| 🗂 Galeri | Dış model setlerini (ör. benchmark) yan yana açar. |

Tüm koordinatlar **mm, Sculta çerçevesi (Z yukarı)**; "Ön" görünüm +Y yönüne bakar.

## Ajanlara bağlama

Ana yol beceri ve komut satırıdır; MCP kaydı gerekmez.

```powershell
python atolye.py install
```

Beceriyi bu klasörün yoluyla birlikte Claude Code (`~/.claude/skills/atolye3d`), Codex (`~/.codex/skills/atolye3d`)
ve Antigravity'ye (eklenti olarak) kurar. `python atolye.py uninstall` hepsini kaldırır. Kurulduktan sonra herhangi
bir klasörde, herhangi bir sohbette "şunu tasarla" demek yeter.

MCP isteyen proje için: `.mcp.json` (Claude Code) ve `.codex/config.toml` (Codex) bu depoda hazır; aynı araçları
`studio/mcp_stdio.py` üzerinden sunar.

## Komutlar

`python atolye.py --help` hepsini listeler. En çok kullanılanlar:

| | |
|---|---|
| `inbox`, `state` | kullanıcının bıraktıkları ve ekranında ne olduğu |
| `designs`, `projects`, `new`, `init` | kitaplık |
| `report`, `features`, `params`, `set` | derleme raporu, delikler ve düzlemler, parametreler |
| `shot` | ekran görüntüsü (PNG yolu döner) |
| `show`, `scenes`, `scene`, `ui` | sahne |
| `wait` | kullanıcı bir düğmeye basana ya da bir şey gönderene kadar bekle |
| `done`, `note-done`, `marks`, `selection` | isteği kapat, notu kapat, işaretler, seçim |
| `export`, `freecad` | STEP / STL / 3MF / OBJ / GLB, FreeCAD |
| `call <araç> ...`, `tools` | diğer bütün araçlar |

## Kaldırma

Her şey tek yerde durur: bu klasör (`build/` ve `projects/` dahil). Dışarıdaki izler yalnız şunlardır:
`python atolye.py uninstall` ile kaldırılan beceri kopyaları ve isteğe bağlı FreeCAD kurulumu
(`winget uninstall FreeCAD.FreeCAD`).
