# Usar DeepSeek Harness desde el móvil

Esta guía describe cómo exponer el harness y emparejar otro navegador con el PIN
temporal. El emparejamiento LAN es un cambio de este fork, todavía no upstream.
La rama de despliegue actual es `replay/upstream-20261218` (base
`dsh-v0.3.0-rc.4`) y la guía canónica del fork es [`../GUIDE.md`](../GUIDE.md).

## Arranque rápido

El servicio de usuario atiende el despliegue:

```sh
systemctl --user status dsh-web.service
systemctl --user restart dsh-web.service
```

La unidad está en `~/.config/systemd/user/dsh-web.service` y ejecuta la copia
versionada [`../arrancar-web.sh`](../arrancar-web.sh) desde el repositorio con:

- `DSH_HOST=192.168.1.142`: IP concreta del puesto donde escucha.
- `DSH_PAIRING_HOST=dsp.bitmachin.net`: autoridad que recibe el formulario de
  PIN.
- `--sin-avisos --permitir-multi`: el servicio convive con el otro `dsh web`
  del puesto (el `3080` de la sesión de escritorio).

La URL pública es `https://dsp.bitmachin.net/`; el túnel o proxy que la publica
no forma parte de este repositorio. En la red local el listener está en
`http://192.168.1.142:3081/`.

También puedes arrancar con el lanzador instalado o desde el repositorio:

```sh
~/Desarrollo/deepseek-harness-web/arrancar-web.sh
./local-changes/arrancar-web.sh
```

Opciones útiles:

```sh
./arrancar-web.sh --puerto 3081      # otro puerto
./arrancar-web.sh --abrir            # abre también el navegador del ordenador
./arrancar-web.sh --solo-build       # compila si hace falta y no arranca
./arrancar-web.sh --sin-build        # arranca sin comprobar la compilación
./arrancar-web.sh --permitir-multi   # arranca aunque haya otro dsh web
./arrancar-web.sh --ayuda            # ayuda completa
```

El lanzador guarda la huella de la última compilación en
`$REPO/.artifacts/arrancar-web.stamp` y solo recompila cuando cambia `git HEAD`,
el estado de los ficheros con seguimiento o `pnpm-lock.yaml`, o cuando faltan
los artefactos.

## Consultar el PIN

`dsh web` imprime el PIN al arrancar. En el servicio queda en el journal:

```sh
journalctl --user -u dsh-web.service -b --no-pager | grep 'pairing PIN' | tail -n 1
```

La línea tiene este aspecto:

```text
dsh web: http://192.168.1.142:3081/?token=... (pairing PIN: 123456)
```

El PIN cambia cada vez que se reinicia el proceso. Comprueba que el servicio
está activo antes de leerlo y no reutilices una línea de un arranque anterior.

## Emparejar el móvil u otro navegador

1. Abre `https://dsp.bitmachin.net/` (o `http://192.168.1.142:3081/` en la red
   local).
2. La primera visita muestra una página mínima de emparejamiento. Escribe el
   PIN de seis dígitos y envía el formulario.
3. El servidor responde con una cookie de sesión firmada y ligada a esa
   authority, y redirige a la raíz limpia. A partir de ahí el navegador funciona
   como el local, incluidos los ajustes.

El PIN vive solo en memoria y cambia al reiniciar el proceso. Tras cinco intentos
fallidos desde la misma dirección de origen, esa dirección queda bloqueada cinco
minutos; cuando se agotan los 50 intentos fallidos de **todos** los pares juntos,
el emparejamiento se detiene hasta reiniciar el proceso. El aviso aparece en la
consola del servidor.

La página solo se sirve a peticiones `GET` sin sesión válida cuya autoridad esté
en la lista de emparejamiento. El formulario hace `POST /pair` con
`application/x-www-form-urlencoded` y el PIN no va en la URL.

## Un solo escritor por sesión

El harness mantiene **un único escritor por sesión**, con un bloqueo de fichero
a nivel de kernel (`session.lock`, `flock`) que actúa **entre procesos**. Dos
procesos `dsh web` que compartan `$DSH_HOME` ven la misma lista de sesiones, pero
solo el proceso que activa una sesión puede escribirla; el otro falla al abrirla:

```
resume failed for session "session-...": SessionAlreadyOwnedError:
session "session-..." is already owned by an active write handle (gateway/internal)
```

En el puesto conviven actualmente el `dsh web` de escritorio en el `3080` y el
servicio en el `3081`; el servicio usa `--permitir-multi` para arrancar aunque
el `3080` esté ocupado. Evita abrir y escribir la misma sesión desde los dos
procesos a la vez. Si quieres el entorno clásico de un único servidor, detén el
otro proceso y arranca uno solo:

```sh
ss -ltnp | grep -E ':(3080|3081|3082)'
```

## Requisitos

- Node en el rango soportado por `0.3.0` (`^24.22.3 || >=26.13.1`) y
  dependencias instaladas (`pnpm install`).
- Artefactos construidos. El lanzador los construye si faltan o si detecta
  cambios; en manual, `pnpm run build`.
- El móvil en la misma red local que el ordenador, o la URL pública por el túnel
  o proxy configurado.

## Arranque manual

Desde la raíz del repositorio:

```sh
pnpm dsh web --host 192.168.1.142 --port 3081 \
  --trusted-host dsp.bitmachin.net \
  --pairing-host dsp.bitmachin.net --no-open
```

Equivalente con el perfil explícito:

```sh
pnpm dsh --profile web --host 192.168.1.142 --port 3081 \
  --trusted-host dsp.bitmachin.net \
  --pairing-host dsp.bitmachin.net --no-open
```

`--host` debe ser una IP concreta de una interfaz local; `--host 0.0.0.0` sigue
rechazándose. `--pairing-host` declara la autoridad que recibe el formulario de
PIN y debe aparecer también en `--trusted-host`. Sin ese flag no hay formulario
de emparejamiento. `--port` elige el puerto (por defecto 3080; `0` deja que el
sistema operativo elija uno libre). `--no-open` evita abrir el navegador del
ordenador.

La línea de arranque tiene este aspecto:

```text
dsh web: http://192.168.1.142:3081/?token=... (pairing PIN: 123456)
```

- La URL con token es la del navegador del propio ordenador.
- El paréntesis con `pairing PIN` es el que usa el móvil; el PIN se introduce en
  la página de emparejamiento de la URL limpia.

## Seguridad y límites

- El listener sirve HTTP plano. Si se publica por el túnel o proxy, la seguridad
  del tramo público depende de ese proxy (en `dsp.bitmachin.net` es HTTPS); el
  tramo local al listener sigue sin TLS.
- El PIN y la cookie de sesión viajan por la red sin cifrar. Limita el puerto a
  una red privada de confianza o al proxy que lo publica.
- Un móvil emparejado comparte los ajustes del escritorio: ambos leen y escriben
  el mismo `$DSH_HOME/settings.yaml` (y las mismas credenciales). Cualquier
  cambio de proveedor o modelo hecho desde el teléfono afecta también al
  ordenador, y viceversa. La única acción que sigue siendo solo del escritorio es
  abrir el fichero de ajustes en el editor nativo.

## Problemas frecuentes

- **`SessionAlreadyOwnedError` al abrir una sesión en el móvil.** Hay otro
  proceso `dsh web` que ya la tiene activa. Deja de usar la misma sesión desde
  los dos procesos o usa un solo servidor (ver «Un solo escritor por sesión»).
- **El selector de modelo o partes de la configuración salen vacíos.** Normalmente
  es consecuencia de lo anterior. Si persiste, comprueba que el proceso tiene
  credenciales: el harness las lee del entorno heredado, de
  `$DSH_HOME/.credentials.yaml`, del `.env` del directorio de invocación y de
  `$DSH_HOME/.env`.
- **La página de emparejamiento no aparece y sale 401 o 403.** Estás entrando
  por una autoridad que no está en `--pairing-host`/`--trusted-host`, o el
  formulario no se está enviando a `/pair`. Usa el dominio o IP declarados en
  esos flags.
- **El PIN se rechaza repetidamente.** Tras cinco fallos la dirección queda
  bloqueada cinco minutos; si la consola avisa de que el presupuesto del proceso
  se agotó, reinicia el proceso para obtener un PIN nuevo. Comprueba que estás
  usando la última línea del journal.
- **La versión mostrada sigue siendo la vieja.** Reinstala dependencias con
  `pnpm install`, compila con `pnpm run build` y reinicia
  `systemctl --user restart dsh-web.service`; el lanzador también recompila solo
  si la huella cambió.
