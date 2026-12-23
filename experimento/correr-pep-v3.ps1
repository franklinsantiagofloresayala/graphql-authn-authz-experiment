# Medición de rendimiento con los tres puntos de aplicación de la política en la misma sesión:
#   middleware (puertos 320x), resolutor (330x) y control previo sobre el árbol sintáctico, AST (340x).
# 10 bloques de 36 corridas (6 tratamientos x 3 puntos x 2 operaciones), 10 s medidos y 2 s de calentamiento.
# El script arranca los seis ms-auth y las 18 instancias de ms-data, impide la suspensión del equipo,
# activa el plan "Alto rendimiento" y, al terminar, detiene los servicios y restaura el plan anterior.
# Resultados: resultados/rendimiento_pep_v3.csv y rendimiento_pep_v3_sondas.csv (los anteriores no se tocan).
# Estado: resultados/corrida_pep_v3_estado.log (la línea FIN indica que terminó).
# Uso (desde la raíz del proyecto): powershell -ExecutionPolicy Bypass -File experimento\correr-pep-v3.ps1 [bloques]
param([int]$Bloques = 10)
$ErrorActionPreference = 'Continue'
$raiz = Split-Path $PSScriptRoot -Parent
Set-Location $raiz
$res = Join-Path $PSScriptRoot 'resultados'
$estado = Join-Path $res 'corrida_pep_v3_estado.log'
function Registrar($m) { "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m | Add-Content -Path $estado -Encoding UTF8 }
function Puerto-Activo($p) { $c = New-Object Net.Sockets.TcpClient; try { $c.Connect('localhost', $p); $true } catch { $false } finally { $c.Close() } }

Add-Type -Namespace Win32 -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'
$ES_CONTINUOUS = [uint32]2147483648; $ES_SYSTEM_REQUIRED = [uint32]1
[Win32.Power]::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED) | Out-Null

$planAnterior = ([regex]::Match((powercfg /getactivescheme), '[0-9a-f]{8}-[0-9a-f-]{27}')).Value
powercfg /setactive '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c'
Registrar "Inicio ($Bloques bloques). Plan anterior: $planAnterior; plan activo: Alto rendimiento."

$puertos = @(3101..3106) + @(3201..3206) + @(3301..3306) + @(3401..3406)
try {
    # Servicios: seis ms-auth y tres instancias de ms-data por tratamiento.
    foreach ($i in 1..6) {
        Start-Process cmd.exe -WorkingDirectory "$raiz\T$i" -ArgumentList '/c', "node dist\main.js > `"$res\svc_auth$i.log`" 2>&1" -WindowStyle Hidden
    }
    Start-Sleep 8
    $variantes = @(
        @{ base = 3200; env = '' },
        @{ base = 3300; env = 'set AUTHZ_ENFORCEMENT=resolver&& set GRAPHQL_INTROSPECTION=false&& ' },
        @{ base = 3400; env = 'set AUTHZ_ENFORCEMENT=ast&& set GRAPHQL_INTROSPECTION=false&& ' }
    )
    foreach ($v in $variantes) {
        foreach ($i in 1..6) {
            $p = $v.base + $i
            Start-Process cmd.exe -WorkingDirectory "$raiz\ms-data" -ArgumentList '/c', "set PORT=$p&& set MS_AUTH_URL=http://localhost:310$i&& $($v.env)node dist\main.js > `"$res\svc_data$p.log`" 2>&1" -WindowStyle Hidden
        }
    }
    $limite = (Get-Date).AddMinutes(3)
    do { Start-Sleep 5; $caidos = $puertos | Where-Object { -not (Puerto-Activo $_) } } while ($caidos -and (Get-Date) -lt $limite)
    if ($caidos) { Registrar "ERROR: servicios sin responder en los puertos $($caidos -join ', '). Se aborta."; return }
    Registrar 'Servicios activos (24). Pausa de 60 s para estabilizar.'
    Start-Sleep 60

    $env:OUT_NAME = 'rendimiento_pep_v3.csv'; $env:SEED = '20261222'; $env:PEPS = 'middleware,resolutor,ast'
    Registrar "Medición iniciada (run-load-pep.js, $Bloques bloques de 36 corridas)."
    node experimento\run-load-pep.js $Bloques 10 2 *> (Join-Path $res 'rendimiento_pep_v3.log')
    Registrar "Medición terminada (código $LASTEXITCODE)."
}
finally {
    foreach ($p in $puertos) {
        $l = netstat -ano | Select-String ":$p\s+.*LISTENING" | Select-Object -First 1
        if ($l) { $procId = ($l.Line.Trim() -split '\s+')[-1]; Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue }
    }
    if ($planAnterior) { powercfg /setactive $planAnterior }
    [Win32.Power]::SetThreadExecutionState($ES_CONTINUOUS) | Out-Null
    Registrar 'FIN. Servicios detenidos y plan de energía restaurado.'
}
