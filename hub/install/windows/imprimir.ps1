# EROika · Impresión raw ESC/POS en Windows via winspool.drv (WritePrinter)
# Uso: powershell -ExecutionPolicy Bypass -File imprimir.ps1 -Printer "POS-80C" -DataFile "C:\temp\ticket.bin"
# El archivo DataFile contiene los bytes ESC/POS crudos generados por el hub.

param(
    [Parameter(Mandatory=$true)][string]$Printer,
    [Parameter(Mandatory=$true)][string]$DataFile
)

if (-not (Test-Path $DataFile)) {
    Write-Error "No se encontro el archivo de datos: $DataFile"
    exit 1
}

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public class RawPrinterHelper {
    [DllImport("winspool.drv", CharSet = CharSet.Auto, SetLastError = true)]
    public static extern bool OpenPrinter(string pPrinterName, out IntPtr hPrinter, IntPtr pDefault);

    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool StartDocPrinter(IntPtr hPrinter, int level, ref DOC_INFO_1 pDocInfo);

    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool EndDocPrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool StartPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool EndPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", SetLastError = true)]
    public static extern bool WritePrinter(IntPtr hPrinter, byte[] pBuf, int cbBuf, out int pcWritten);

    [StructLayout(LayoutKind.Sequential)]
    public struct DOC_INFO_1 {
        [MarshalAs(UnmanagedType.LPStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPStr)] public string pDatatype;
    }

    public static bool PrintRaw(string printerName, byte[] data) {
        IntPtr hPrinter = IntPtr.Zero;
        if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero)) return false;
        try {
            DOC_INFO_1 docInfo = new DOC_INFO_1();
            docInfo.pDocName = "EROika Ticket";
            docInfo.pOutputFile = null;
            docInfo.pDatatype = "RAW";

            if (!StartDocPrinter(hPrinter, 1, ref docInfo)) return false;
            try {
                if (!StartPagePrinter(hPrinter)) return false;
                try {
                    int written = 0;
                    bool ok = WritePrinter(hPrinter, data, data.Length, out written);
                    return ok && written == data.Length;
                } finally {
                    EndPagePrinter(hPrinter);
                }
            } finally {
                EndDocPrinter(hPrinter);
            }
        } finally {
            ClosePrinter(hPrinter);
        }
    }
}
"@

$data = [System.IO.File]::ReadAllBytes($DataFile)
if ($data.Length -eq 0) {
    Write-Error "El archivo de datos esta vacio."
    exit 1
}

$result = [RawPrinterHelper]::PrintRaw($Printer, $data)
if ($result) {
    Write-Output "OK $($data.Length) bytes impresos en $Printer"
    exit 0
} else {
    $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
    Write-Error "No se pudo imprimir en $Printer (Win32 error: $err)"
    exit 1
}
