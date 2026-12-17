# Atölye3D: sunucuyu (çalışmıyorsa) başlatır ve görüntüleyiciyi tarayıcıda açar.
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
python "$root\atolye.py" open
