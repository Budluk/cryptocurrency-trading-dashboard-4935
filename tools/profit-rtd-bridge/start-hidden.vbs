' Inicia o bridge RTD do Profit Pro (B3) em segundo plano, sem janela, se ainda nao estiver rodando.
' Mantem cotacoes e candles ao vivo no painel B3. Compile antes com build.cmd.
' Para iniciar no logon: crie um atalho/copia deste script na pasta shell:startup.
Option Explicit
Dim sh, fso, dir, exe, wmi, procs, p, running
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
exe = fso.BuildPath(fso.BuildPath(dir, "bin"), "bridge.exe")
If Not fso.FileExists(exe) Then
  WScript.Quit 1
End If
running = False
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
Set procs = wmi.ExecQuery("SELECT Name FROM Win32_Process WHERE Name = 'bridge.exe'")
For Each p In procs
  running = True
Next
If Not running Then
  sh.CurrentDirectory = dir
  sh.Run """" & exe & """", 0, False
End If
