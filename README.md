# Atölye3D

Yapay zekâ ajanlarıyla (Claude, Codex/GPT, Antigravity/Gemini) parametrik 3D parça tasarlamak için bir çalışma alanı.
Tasarımlar [Sculta](https://github.com/wrong-nebula/sculta) betikleridir. Canlı bir tarayıcı görüntüleyici modeli
gösterir, sen ölçer ve not bırakırsın, ajan da bu notları MCP üzerinden okuyup betiği düzeltir.

```
designs/<ad>.sculta        tasarım (tek gerçek kaynak, git'te)
designs/<ad>.notes.json    görüntüleyicide bırakılan notlar ve ajanın yanıtları (git'te)
build/                     derlenen GLB, ekran görüntüleri, eski sürüm önbelleği (git'te değil)
studio/server.py           izleyici + derleyici + görüntüleyici sunucusu + MCP uç noktası (/mcp)
studio/mcp_stdio.py        ajanların başlattığı stdio MCP köprüsü; sunucu kapalıysa açar
studio/viewer/             three.js görüntüleyici
AGENTS.md                  ajanların çalışma döngüsü (CLAUDE.md ve GEMINI.md buraya yönlendirir)
```

Sadece Python 3 standart kütüphanesi ve Sculta gerekir. three.js tarayıcıda jsdelivr CDN'inden yüklenir.

## Başlatma

- `start.ps1` sunucuyu açar ve görüntüleyiciyi tarayıcıda açar: http://127.0.0.1:8770/
- Ya da hiçbir şey yapma: ajan ilk MCP aracını çağırdığında sunucu arka planda kendiliğinden açılır.
- Sculta yolu: `sculta` PATH'te değilse `studio/config.local.json` içine `{"sculta_exe": "C:/.../sculta.exe"}` yaz
  (bu dosya git'e girmez) ya da `SCULTA_EXE` ortam değişkenini ayarla.

## Görüntüleyicide neler var

| | |
|---|---|
| Canlı yenileme | `.sculta` kaydedilince ~0,1–1 s içinde derlenir, kamera yerinden oynamadan yeniden yüklenir. Hata olursa son sağlam model kalır, hata satırı kırmızı görünür. |
| Çoklu görünüm | ▢ ◫ ⊞ ile 1, 2 ya da 4 görünüm; her birinde ayrı tasarım/sürüm/görüntü modu. ⛓ kameraları eşitler. Araç çubuğu ve yan panel seçili (mavi çerçeveli) görünüme uygulanır. |
| Gezinme | sol sürükle döndür, sağ sürükle kaydır, tekerlek yakınlaş; İzo/Ön/Sağ/Üst (1–4), Sığdır (F), Ortografik (O) |
| Seç (S) ve Ölç (M) | Tek seçim motoru, filtre **Otomatik / Yüzey / Kenar / Nokta / Parça** (S ile değişir). Otomatik: kenarlar, düz kenarın köşesi, yoksa yüzey. Üzerine gelince mavi vurgu. **Seç**: tıkla, Shift ile ekle/çıkar; yan panel tek öğede Ø/boy/alan, iki öğede ölçüyü gösterir; *Ölçüyü kaydet* ya da *✎ İşaret yap* (Enter). **Ölç**: iki öğeye tıkla, ölçü kendiliğinden kaydedilir. Ölçüler: nokta-nokta (dx/dy/dz), paralel yüzeyler/kenarlar arası dik mesafe, açılar, delik/silindir eksenleri arası, eksenden düzleme, noktadan doğruya/düzleme, gerekirse en yakın mesafe. |
| Delikler | yan panelde tüm delik/silindirler çaplarına göre gruplu; tıklayınca modelde işaretlenir |
| ✎ İşaretle (I) / L | modelin üstüne çizerek göster: **L** basılıyken fare lazer olur, ya da İşaretle modunda sürükle. Her çizim numaralı bir işaret (✎1, ✎2 …) olarak modelde kalır; Claude yolu, üzerinden geçtiği parça/delik/yüzeyleri ve çevrelenen bölgenin içini okur. "✎2'yi incelt" demen yeterli. |
| Not (N) | noktaya tıkla, yaz (Ctrl+Enter). Not; nokta, normal, parça, altındaki delik/yüzey, kamera ve git sürümüyle saklanır |
| Gizle | seçili parçaları gizle (🙈 düğmesi ya da **H**), **Shift+H** hepsini göster; seçilen parça Parçalar listesinde turuncu görünür, listedeki ada tıklamak da o parçayı seçer |
| Montaj | parça listesi (renk, gizle, "yalnız", tıklayınca vurgula), Renkler (parça başına renk), Patlat kaydırıcısı |
| 🎬 Hareket | betikteki sayısal bir parametreyi tarayarak (ör. `open_deg` 0→90) hareket gösterir: sunucu her kareyi Sculta ile derler (yumuşak hızlanma), görüntüleyici oynatır. Oynat/duraklat (Boşluk), zaman çubuğu, hız, ileri-geri döngü. Betikte `# @anim open_deg 0 90 2.5s ease-in-out` satırları hazır hareket düğmesi olur. |
| Görüntü modu (D) | Gölgeli + kenar, Gölgeli, Render (yumuşak gölge + ortam perdelemesi), Tel kafes, X-ray |
| Kesit | X/Y/Z düzlemi, kaydırıcı ile konum, ⇄ ile yön; kesilen yüzler kırmızı dolu |
| Sürümler | her görünümde git geçmişinden herhangi bir sürüm; **Karşılaştır** başka bir sürümü turuncu hayalet olarak bindirir |
| Ajan kartları | ajan görüntüleyicinin üstüne tablo/resim/düğmeli kart açabilir; düğmeye basınca ajana iletilir |
| 🗂 Galeri | dış model setlerini yan yana açar, ör. benchmark: her istem için solda Blender, sağda Sculta, her ajanın modeli adı, token ve süresiyle etiketli; ◀ ▶ ile istemler arasında gez. Doğrudan bağlantı: `/?gallery=bench&prompt=p7_pillow_block`. Galeriler `studio/config.local.json` → `"galleries"` içinde tanımlanır (kök klasör, glob, yol alanları, etiketler, istem metni, istatistik CSV'si). |
| 📷 | o anki düzenin ekran görüntüsünü indirir |

Tüm koordinatlar **mm, Sculta çerçevesi (Z yukarı)**; "Ön" görünüm +Y yönüne bakar.

## MCP araçları (ajan için)

`list_designs`, `open_design`, `get_status`, `get_features`, `set_layout`, `set_view`, `set_display`, `set_section`,
`set_parts`, `compare`, `screenshot`, `annotate`, `clear_annotations`, `show_panel`, `close_panel`, `wait_for_user`,
`get_gestures`, `clear_gestures`, `get_pointer`, `get_notes`, `resolve_note`, `get_selection`, `eval_js`, `rebuild`. Ayrıntılar `AGENTS.md` içinde.
Birden çok sekme açıksa ajan komutları kullanıcının o an baktığı (görünür, odaklı) sekmeye gider; ajan ekranda bir şey yaptığında altta mor bir bildirim çıkar.

## Ajanlara bağlama

- Claude Code: bu klasörde açınca `.mcp.json` ile kendiliğinden gelir.
- Codex: `.codex/config.toml` yalnızca güvenilen projede okunur. Genel kayıt:
  `codex mcp add atolye3d -- python <klasör>/studio/mcp_stdio.py`
  (araçların onaysız çalışması için `config.toml` içinde `default_tools_approval_mode = "approve"`).
- Antigravity: `agy mcp add atolye3d python <klasör>/studio/mcp_stdio.py`
