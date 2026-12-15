# Opendive Windows input bridge. Experimental.
# Invoked by the Electron main process with -Encoded <base64 JSON>.
param([Parameter(Mandatory = $true)][string]$Encoded)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class OpendiveNativeInput {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
}
"@

function Decode-Command([string]$text) {
  return [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($text))
}

function Move-Pointer([int]$x, [int]$y) {
  [OpendiveNativeInput]::SetCursorPos($x, $y) | Out-Null
}

function Send-Mouse([uint32]$flags, [int]$dx = 0, [int]$dy = 0, [int]$data = 0) {
  $u = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$data), 0)
  [OpendiveNativeInput]::mouse_event($flags, [uint32]$dx, [uint32]$dy, $u, [UIntPtr]::Zero)
}

function Escape-SendKeys([string]$text) {
  $out = ""
  foreach ($ch in $text.ToCharArray()) {
    $c = [string]$ch
    if ($c -eq "`n" -or $c -eq "`r") { $out += "{ENTER}" }
    elseif ($c -eq "`t") { $out += "{TAB}" }
    elseif ("{}+^%~()[]".Contains($c)) { $out += "{" + $c + "}" }
    else { $out += $c }
  }
  return $out
}

function Key-Token([string]$key) {
  switch ($key.ToLower()) {
    "enter" { return "{ENTER}" }
    "return" { return "{ENTER}" }
    "tab" { return "{TAB}" }
    "space" { return " " }
    "backspace" { return "{BACKSPACE}" }
    "delete" { return "{DELETE}" }
    "del" { return "{DELETE}" }
    "esc" { return "{ESC}" }
    "escape" { return "{ESC}" }
    "up" { return "{UP}" }
    "down" { return "{DOWN}" }
    "left" { return "{LEFT}" }
    "right" { return "{RIGHT}" }
    "home" { return "{HOME}" }
    "end" { return "{END}" }
    "pageup" { return "{PGUP}" }
    "pagedown" { return "{PGDN}" }
    "insert" { return "{INSERT}" }
    "f1" { return "{F1}" }
    "f2" { return "{F2}" }
    "f3" { return "{F3}" }
    "f4" { return "{F4}" }
    "f5" { return "{F5}" }
    "f6" { return "{F6}" }
    "f7" { return "{F7}" }
    "f8" { return "{F8}" }
    "f9" { return "{F9}" }
    "f10" { return "{F10}" }
    "f11" { return "{F11}" }
    "f12" { return "{F12}" }
    default {
      if ($key.Length -eq 1) { return $key.ToLower() }
      throw "Unsupported key '$key' in Windows bridge"
    }
  }
}

try {
  $json = Decode-Command $Encoded
  $cmd = $json | ConvertFrom-Json
  switch ($cmd.cmd) {
    "move" {
      Move-Pointer ([int]$cmd.x) ([int]$cmd.y)
    }
    "click" {
      $left = 0x0002; $leftUp = 0x0004
      $right = 0x0008; $rightUp = 0x0010
      $middle = 0x0020; $middleUp = 0x0040
      $down = $left; $up = $leftUp
      if ($cmd.button -eq "right") { $down = $right; $up = $rightUp }
      elseif ($cmd.button -eq "middle") { $down = $middle; $up = $middleUp }
      Move-Pointer ([int]$cmd.x) ([int]$cmd.y)
      Start-Sleep -Milliseconds 20
      $count = 1
      if ($cmd.count) { $count = [Math]::Max(1, [int]$cmd.count) }
      for ($i = 0; $i -lt $count; $i++) {
        Send-Mouse ([uint32]$down)
        Start-Sleep -Milliseconds 30
        Send-Mouse ([uint32]$up)
        if ($i -lt $count - 1) { Start-Sleep -Milliseconds 70 }
      }
    }
    "drag" {
      Move-Pointer ([int]$cmd.from_x) ([int]$cmd.from_y)
      Start-Sleep -Milliseconds 20
      Send-Mouse ([uint32]0x0002)
      $steps = 10
      for ($i = 1; $i -le $steps; $i++) {
        $t = $i / $steps
        $x = [int]($cmd.from_x + ($cmd.to_x - $cmd.from_x) * $t)
        $y = [int]($cmd.from_y + ($cmd.to_y - $cmd.from_y) * $t)
        Move-Pointer $x $y
        Start-Sleep -Milliseconds 12
      }
      Send-Mouse ([uint32]0x0004)
    }
    "scroll" {
      if ($null -ne $cmd.x -and $null -ne $cmd.y) {
        Move-Pointer ([int]$cmd.x) ([int]$cmd.y)
        Start-Sleep -Milliseconds 15
      }
      $dy = 0; $dx = 0
      if ($cmd.dy) { $dy = [int]$cmd.dy }
      if ($cmd.dx) { $dx = [int]$cmd.dx }
      if ($dy -ne 0) {
        Send-Mouse ([uint32]0x0800) 0 0 (-1 * $dy * 120)
      }
      if ($dx -ne 0) {
        Send-Mouse ([uint32]0x01000) 0 0 ($dx * 120)
      }
    }
    "type" {
      if ($cmd.text) {
        [System.Windows.Forms.SendKeys]::SendWait((Escape-SendKeys ([string]$cmd.text)))
      }
    }
    "key" {
      $mods = ""
      $mains = @()
      foreach ($k in $cmd.keys) {
        $lower = ([string]$k).ToLower()
        if ($lower -eq "ctrl" -or $lower -eq "control") { $mods += "^" }
        elseif ($lower -eq "shift") { $mods += "+" }
        elseif ($lower -eq "alt" -or $lower -eq "option") { $mods += "%" }
        else { $mains += $lower }
      }
      if ($mains.Count -eq 0) { throw "No main key in chord" }
      $send = $mods
      foreach ($m in $mains) { $send += (Key-Token $m) }
      [System.Windows.Forms.SendKeys]::SendWait($send)
    }
    default {
      throw "Unknown command $($cmd.cmd)"
    }
  }
  Write-Output (ConvertTo-Json -Compress @{ ok = $true })
}
catch {
  Write-Output (ConvertTo-Json -Compress @{ ok = $false; error = $_.Exception.Message })
  exit 1
}
