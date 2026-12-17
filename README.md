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
| Canlı yenileme | `.sculta` kaydedilince ~0,1–1 s içinde derlenir ve kamera yerinden oynamadan yeniden yüklenir. Hata olursa son sağlam model kalır, hata metni altta kırmızı görünür. |
| Gezinme | sol sürükle döndür, sağ sürükle kaydır, tekerlek yakınlaş; İzo/Ön/Sağ/Üst (1–4), Sığdır (F), Ortografik (O) |
| Seçim | Gez modunda tıklanan nokta, yüzey normali ve parça adı gösterilir; ajan `get_selection` ile görür |
| Ölçüm (M) | iki noktaya tıkla: mesafe ve dx/dy/dz. Üçgen köşelerine 12 px içinde yapışır (⌖), Alt ile serbest |
| Not (N) | noktaya tıkla, yaz (Ctrl+Enter). Not; nokta, normal, parça, kamera ve git sürümüyle saklanır. Listede nota tıklayınca kamera o açıya döner |
| Kesit | X/Y/Z düzlemi, kaydırıcı ile konum, ⇄ ile yön; kesilen yüzler kırmızı dolu görünür |
| Parçalar | çok parçalı sahnede parça gizle/göster |
| Sürümler | üstteki listeden git geçmişindeki herhangi bir sürümü aç (o anki betikten derlenir) |
| Rapor | Sculta'nın su geçirmezlik / boyut / `--critique` çıktısı yan panelde |

Tüm koordinatlar **mm, Sculta çerçevesi (Z yukarı)**; "Ön" görünüm +Y yönüne bakar.

## MCP araçları (ajan için)

`list_designs`, `open_design` (eski sürüm dahil), `get_status`, `get_notes`, `resolve_note`, `get_selection`,
`set_view`, `screenshot` (görüntüleyicinin gösterdiği her şey, etiketlerle; sekme yoksa Sculta render'ı),
`set_section`, `set_parts`, `show_marker`, `clear_markers`, `rebuild`.
Birden çok görüntüleyici sekmesi açıksa komutlar en son dokunulan sekmeye gider.

## Ajanlara bağlama

- Claude Code: bu klasörde açınca `.mcp.json` ile kendiliğinden gelir.
- Codex: `.codex/config.toml` yalnızca güvenilen projede okunur. Genel kayıt:
  `codex mcp add atolye3d -- python <klasör>/studio/mcp_stdio.py`
  (araçların onaysız çalışması için `config.toml` içinde `default_tools_approval_mode = "approve"`).
- Antigravity: `agy mcp add atolye3d python <klasör>/studio/mcp_stdio.py`
