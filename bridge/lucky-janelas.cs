// LUCKY — janelas abertas como na barra de tarefas do Windows (Monitor PC > Aplicativos Abertos).
// Compilado uma vez pelo PowerShell (lucky-system.mjs) e reaproveitado a cada leitura.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class LuckyJanelas
{
    delegate bool EnumProc(IntPtr hwnd, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc callback, IntPtr param);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hwnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);

    const uint GW_OWNER = 4;
    const int GWL_EXSTYLE = -20;
    const int WS_EX_TOOLWINDOW = 0x80;
    const int DWMWA_CLOAKED = 14;

    /** "pid<TAB>título" de cada janela que aparece na barra de tarefas. */
    public static string[] Listar()
    {
        var result = new List<string>();
        EnumWindows((hwnd, param) =>
        {
            if (!IsWindowVisible(hwnd) || GetWindow(hwnd, GW_OWNER) != IntPtr.Zero) return true;
            if ((GetWindowLong(hwnd, GWL_EXSTYLE) & WS_EX_TOOLWINDOW) != 0) return true;
            int cloaked;
            if (DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, 4) == 0 && cloaked != 0) return true; // outra área de trabalho / oculta
            int length = GetWindowTextLength(hwnd);
            if (length == 0) return true;
            var title = new StringBuilder(length + 1);
            GetWindowText(hwnd, title, title.Capacity);
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            // Apps da Loja (Calculadora, Fotos, WhatsApp...): a janela é do ApplicationFrameHost; o app de verdade é a janela filha
            uint real = pid;
            EnumChildWindows(hwnd, (child, p) =>
            {
                uint childPid;
                GetWindowThreadProcessId(child, out childPid);
                if (childPid != pid) { real = childPid; return false; }
                return true;
            }, IntPtr.Zero);
            result.Add(real + "\t" + title.ToString());
            return true;
        }, IntPtr.Zero);
        return result.ToArray();
    }
}
