# Ejecuta las dos mediciones de rendimiento sin intervención, con el equipo en un estado fijo:
#   1. Costo de cada tratamiento (run-load.js): 8 bloques de 30 corridas, 15 s medidos y 3 s de calentamiento.
#   2. Middleware frente a resolver (run-load-pep.js): 8 bloques de 24 corridas, 10 s medidos y 2 s de calentamiento.
# Durante la ejecución activa el plan "Alto rendimiento" e impide la suspensión; al terminar restaura el plan anterior.
# Los resultados nuevos van a rendimiento_v3*.csv y rendimiento_pep_v2*.csv; los anteriores no se modifican.
# Uso (desde la raíz del proyecto): powershell -ExecutionPolicy Bypass -File experimento\correr-rendimiento.ps1
$ErrorActionPreference = 'Continue'
$raiz = Split-Path $PSScriptRoot -Parent
Set-Location $raiz
$res = Join-Path $PSScriptRoot 'resultados'
$estado = Join-Path $res 'corrida_rendimiento_estado.log'
function Registrar($m) { "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m | Add-Content -Path $estado -Encoding UTF8 }

# Impedir la suspensión del sistema mientras este proceso siga vivo.
Add-Type -Namespace Win32 -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'
$ES_CONTINUOUS = [uint32]2147483648; $ES_SYSTEM_REQUIRED = [uint32]1
[Win32.Power]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED) | Out-Null

# Plan de energía: Alto rendimiento durante la medición.
$planAnterior = ([regex]::Match((powercfg /getactivescheme), '[0-9a-f]{8}-[0-9a-f-]{27}')).Value
$altoRendimiento = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'
powercfg /setactive $altoRendimiento
Registrar "Inicio. Plan anterior: $planAnterior; plan activo: Alto rendimiento."

try {
    $env:OUT_NAME = 'rendimiento_v3.csv'; $env:SEED = '20261210'
    Registrar 'Medición 1 (run-load.js, 8 bloques) iniciada.'
    node experimento\run-load.js 8 15 3 *> (Join-Path $res 'rendimiento_v3.log')
    Registrar "Medición 1 terminada (código $LASTEXITCODE)."

    $env:OUT_NAME = 'rendimiento_pep_v2.csv'; $env:SEED = '20261211'
    Registrar 'Medición 2 (run-load-pep.js, 8 bloques) iniciada.'
    node experimento\run-load-pep.js 8 10 2 *> (Join-Path $res 'rendimiento_pep_v2.log')
    Registrar "Medición 2 terminada (código $LASTEXITCODE)."
}
finally {
    if ($planAnterior) { powercfg /setactive $planAnterior }
    [Win32.Power]::SetThreadExecutionState($ES_CONTINUOUS) | Out-Null
    Registrar 'FIN. Plan de energía restaurado.'
}
