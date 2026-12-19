Output assets/demo.gif
Set Shell "powershell"
Set FontSize 16
Set Width 820
Set Height 400
Set Padding 8
Set Theme "Catppuccin Mocha"

Type "jsc run examples\hello.js"
Enter
Sleep 2s

Type "jsc build --release examples\hello.js"
Enter
Sleep 2s

Type ".\build\release\hello.exe"
Enter
Sleep 2s