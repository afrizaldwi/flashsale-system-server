# Jalankan di PowerShell (Run as Administrator) pada Mesin 1 dan Mesin 2
# untuk membuka port TCP jembatan Ambassador antar-laptop di jaringan lokal.
New-NetFirewallRule -DisplayName "TEDUH 2-Host Cross-Site" `
  -Direction Inbound -Protocol TCP `
  -LocalPort 8080,18081,18082,19001,15431,15432,15433,16379,26371,28081,28082,29001,25431,25432,25433,26379,26372,26373 `
  -Action Allow -Profile Private,Public -ErrorAction SilentlyContinue
Write-Host "Firewall rule 'TEDUH 2-Host Cross-Site' siap!"
