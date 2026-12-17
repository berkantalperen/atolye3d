# Sculta Studio

Başlat: `start.ps1` (ya da ajan MCP aracını ilk çağırdığında sunucu kendiliğinden açılır). Viewer: http://127.0.0.1:8770/

- Gez: sol tık nokta seçer (ajan `get_selection` ile görür). Sürükle döndür, sağ tık kaydır, tekerlek yakınlaştır.
- Ölç (M): iki noktaya tıkla; mesafe ve dx/dy/dz (mm, Z yukarı).
- Not (N): noktaya tıkla, notu yaz (Ctrl+Enter). Notlar `designs/<ad>.notes.json` içinde, ajan `get_notes` ile okur.
- Üstteki sürüm listesi git geçmişindeki eski sürümleri açar. Kesit X/Y/Z ile içine bakılır.

MCP kaydı (bu klasör dışında da kullanmak için, bir kez):
- Claude Code: bu klasörde `.mcp.json` hazır. Genel: `claude mcp add -s user sculta-studio -- python C:/Users/berka/Desktop/sculta-studio/studio/mcp_stdio.py`
- Codex: `.codex/config.toml` yalnızca güvenilen projede okunur. Genel: `codex mcp add sculta-studio -- python C:/Users/berka/Desktop/sculta-studio/studio/mcp_stdio.py`
- Antigravity: `agy mcp add sculta-studio python C:/Users/berka/Desktop/sculta-studio/studio/mcp_stdio.py`
