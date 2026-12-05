// Make Lumora the default app for XLSX, CSV and PDF.
// HTML is browser-protected by macOS: set it once in Finder (Get Info -> Open with -> Change All).
// Usage: swift scripts/set-default-apps.swift
import Foundation
import CoreServices

let bundleID = "app.lumora.desktop" as CFString
let types: [(String, String)] = [
  ("org.openxmlformats.spreadsheetml.sheet", "XLSX"),
  ("public.comma-separated-values-text", "CSV"),
  ("com.adobe.pdf", "PDF"),
]
for (uti, label) in types {
  let status = LSSetDefaultRoleHandlerForContentType(uti as CFString, .all, bundleID)
  let now = LSCopyDefaultRoleHandlerForContentType(uti as CFString, .all)?.takeRetainedValue() as String? ?? "none"
  print(String(format: "%-5@ %@  -> %@", label as NSString, status == noErr ? "ok " : "ERR \(status)", now))
}

let html = LSCopyDefaultRoleHandlerForContentType("public.html" as CFString, .all)?.takeRetainedValue() as String? ?? "none"
print(html == bundleID as String ? "HTML  ok   -> app.lumora.desktop"
  : "HTML  -> \(html)  (set in Finder: right-click a .html -> Get Info -> Open with: Lumora -> Change All)")
