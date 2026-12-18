# Cambios locales del fork

Esta carpeta guarda los cambios propios de este fork de `deepseek-harness`
sobre el proyecto original, para poder seguir actualizando desde upstream sin
perderlos y sin dejar de recibir las funcionalidades nuevas.

## Si te pide actualizar otro servidor

Si un agente recibe la orden de actualizar este fork en otro servidor que ya
tiene el proyecto, debe ejecutar la sección «Actualizar un servidor que ya
tiene el proyecto» en este orden:

1. Entrar en el repositorio existente y comprobar `git status --short`; si hay
   cambios sin commitear, detenerse y avisar.
2. `git fetch origin`, `git switch replay/upstream-20261218` y
   `git pull --ff-only origin replay/upstream-20261218`.
3. Usar Node 24 y ejecutar `pnpm install` y `pnpm run build`.
4. Revisar `~/.config/systemd/user/dsh-web.service`: `PATH` con Node 24,
   `WorkingDirectory`/`ExecStart` de esa máquina, sus propios `DSH_HOST` y
   `DSH_PAIRING_HOST`, y `--permitir-multi` solo si hay otro `dsh web` en el
   3080.
5. `systemctl --user daemon-reload`, `systemctl --user restart dsh-web.service`,
   comprobar `systemctl --user is-active dsh-web.service`, leer el PIN con
   `journalctl --user -u dsh-web.service -b --no-pager | grep 'pairing PIN' | tail -n 1`
   y verificar que la URL responde y muestra `Versión actual: 0.3.0-rc.4`.

No debe clonar el repositorio, reaplicar `local-changes/patches/` ni borrar
`~/.dsh`. Si un paso falla, debe detenerse y mostrar el error en lugar de dejar
la actualización a medias. Si el checkout todavía está en una rama antigua y no
tiene este texto, puede leer la guía de la rama nueva con
`git fetch origin && git show origin/replay/upstream-20261218:local-changes/GUIDE.md`.

## Cómo está montado

| Remoto | Repositorio | Papel |
| --- | --- | --- |
| `upstream` | `git@github.com:deepseek-ai/deepseek-harness.git` | Proyecto original. Solo lectura. |
| `origin` | `git@github.com:papulo79/deepseek-harness.git` | Tu fork. Aquí se publica todo. |

- `master` es un espejo de `upstream/master`, sin cambios propios: sirve para
  comparar y para la actualización. No lo tengas como rama de trabajo.
- `local/custom` es la rama por defecto del fork y conserva el historial
  anterior de cambios locales. Entra por pull request (ver «Protección del
  fork»).
- `replay/upstream-20261218` es la reproducción limpia actual de esos cambios
  de producto sobre `dsh-v0.3.0-rc.4`, en commits lineales. Es la rama que usa
  el servicio `dsh-web.service` y lleva también esta carpeta `local-changes/`.
  La reproducción anterior, `replay/upstream-20261017`, se hizo sobre
  `dsh-v0.2.1-rc.2` y sigue disponible en el repositorio.

> **No uses el botón *Sync fork* de GitHub.** Sobre la rama por defecto,
> `local/custom`, esa rama no es ancestro de `upstream/master`, así que el botón
> ofrece *descartar* tus commits. La actualización buena es
> `./local-changes/sync-upstream.sh`, que **fusiona** upstream en una rama
> `sync/upstream-<fecha>`, regenera la serie de parches y, con `--push`,
> publica, abre el PR contra la rama de trabajo y lo fusiona.
- `local-changes/patches/` es esa misma serie exportada con `git format-patch`,
  para poder reconstruirla sobre cualquier versión limpia de upstream.

Los cambios incluidos hoy:

- **LAN mobile pairing.** El arranque web acepta autoridades de emparejamiento
  explícitas con `--pairing-host` (que deben estar también en `--trusted-host`)
  y sirve una página de emparejamiento a los navegadores sin sesión que llegan
  por ellas. La página canjea un PIN de seis dígitos, generado en el proceso,
  por la cookie de sesión firmada que ya usa el enlace de lanzamiento local. En
  esta rama una IP concreta es obligatoria: `--host 0.0.0.0` se sigue
  rechazando y no hay autodetección de direcciones LAN. El lanzador deriva la
  autoridad de `DSH_HOST`, `DSH_PAIRING_HOST` y el puerto y pasa ambos flags.
  El emparejamiento vive ahora en `@deepseek-ai/dsh-host-authentication-token`.
  Diseño histórico en
  `local-changes/docs/2026-09-10-web-lan-access-design.md` y plan en
  `local-changes/docs/2026-09-10-web-lan-pairing.md`; la nota de arquitectura
  está en `.agents/notes/implemented/architecture/2026-09-10-lan-mobile-pairing.md`.

## En otra máquina

Un clon trae la rama por defecto `local/custom` (base anterior). Para el
despliegue actual de 0.3.0 cambia a la reproducción limpia:

```sh
git clone git@github.com:papulo79/deepseek-harness.git
cd deepseek-harness
git switch replay/upstream-20261218
./local-changes/arrancar-web.sh      # instala dependencias y compila si faltan
```

Para ver el código de upstream sin tus cambios: `git checkout master`.

## Actualizar un servidor que ya tiene el proyecto

No hace falta volver a descargar el repositorio ni reaplicar parches:

```sh
cd /ruta/al/deepseek-harness
git status --short          # debe estar vacío; si no, guarda o commitea cambios
git fetch origin
git switch replay/upstream-20261218
git pull --ff-only origin replay/upstream-20261218
```

Instala y compila con Node 24 (`pnpm install && pnpm run build`). `~/.dsh` no se
toca: conserva sesiones, credenciales, cookies y los ajustes existentes. La
unidad `~/.config/systemd/user/dsh-web.service` está fuera del repositorio, así
que en ese servidor actualiza su `PATH` a Node 24, mantén sus valores propios de
`DSH_HOST` y `DSH_PAIRING_HOST` y, si la ruta del checkout cambia, ajusta
`WorkingDirectory` y `ExecStart`. Si allí también hay otro `dsh web` en el 3080,
añade `--permitir-multi` a `ExecStart`; si no, déjalo fuera. Si usas la copia
instalada del lanzador, actualízala con
`cp local-changes/arrancar-web.sh ~/Desarrollo/deepseek-harness-web/arrancar-web.sh`.
Después:

```sh
systemctl --user daemon-reload
systemctl --user restart dsh-web.service
systemctl --user status dsh-web.service
journalctl --user -u dsh-web.service -b --no-pager | grep 'pairing PIN' | tail -n 1
curl -sS -o /dev/null -w '%{http_code}\n' https://TU_DOMINIO/
```

En Configuración, el despliegue debe mostrar `Versión actual: 0.3.0-rc.4`. La
unidad de ejemplo de este puesto y el resto de detalles del servicio están en
«Probar el acceso» y en [`docs/usar-en-movil.md`](docs/usar-en-movil.md).

## Probar el acceso: URL pública, servicio y PIN

El despliegue actual se anuncia en `https://dsp.bitmachin.net/`. En esta
máquina lo atiende el servicio de usuario `dsh-web.service`
(`~/.config/systemd/user/dsh-web.service`), que ejecuta la copia versionada del
lanzador con:

- `DSH_HOST=192.168.1.142` — IP concreta donde escucha; `--host 0.0.0.0` no
  está soportado en esta rama.
- `DSH_PAIRING_HOST=dsp.bitmachin.net` — autoridad que recibe el formulario de
  PIN.
- `ExecStart=/home/reverendo/Desarrollo/deepseek-harness/local-changes/arrancar-web.sh --sin-avisos --permitir-multi`
- `--permitir-multi` deja arrancar el servicio junto al otro `dsh web` de este
  puesto (el 3080 de la sesión de escritorio); sin él, el lanzador se niega si
  detecta ocupado ese puerto.

La unidad completa de este puesto, como plantilla para otro servidor:

```ini
[Unit]
Description=DeepSeek Harness Web LAN
Wants=network-online.target
After=network-online.target

[Service]
Type=exec
WorkingDirectory=/home/reverendo/Desarrollo/deepseek-harness
Environment=PATH=/home/reverendo/.nvm/versions/node/v24.24.0/bin:/home/reverendo/.nvm/versions/node/v22.22.1/bin:/usr/local/bin:/usr/bin:/bin
Environment=DSH_HOST=192.168.1.142
Environment=DSH_PAIRING_HOST=dsp.bitmachin.net
ExecStart=/home/reverendo/Desarrollo/deepseek-harness/local-changes/arrancar-web.sh --sin-avisos --permitir-multi
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
```

En otro servidor cambia las rutas, la IP, el dominio y las rutas de Node/pnpm.

`0.3.0` exige Node `^24.22.3 || >=26.13.1`; el servicio debe usar Node 24 en su
`PATH` (por ejemplo `/home/reverendo/.nvm/versions/node/v24.24.0/bin` por
delante de la ruta donde esté `pnpm`). El lanzador pasa la autoridad de
emparejamiento como `--trusted-host` y `--pairing-host`, y el servicio escucha
en `192.168.1.142:3081`. El túnel o proxy que publica `dsp.bitmachin.net` no
forma parte de este repositorio. La URL loopback con token que imprime el
arranque sigue siendo la del puesto de trabajo; la URL pública limpia se abre
en el móvil u otro equipo y muestra el formulario de emparejamiento.

### Consultar el PIN

`dsh web` imprime el PIN en la línea de arranque:

```text
dsh web: http://192.168.1.142:3081/?token=... (pairing PIN: 123456)
```

Si lo arrancas a mano, léelo en esa terminal. Si lo arranca el servicio de
usuario, las líneas quedan en su journal:

```sh
systemctl --user status dsh-web.service
journalctl --user -u dsh-web.service -b --no-pager | grep 'pairing PIN' | tail -n 1
```

La última línea con `pairing PIN:` corresponde al proceso que está en marcha.
El PIN cambia cada vez que el servicio o el proceso se reinicia. Para seguir
un arranque nuevo:

```sh
journalctl --user -u dsh-web.service -f | grep --line-buffered 'pairing PIN'
```

Después de reconstruir o cambiar la configuración:

```sh
systemctl --user restart dsh-web.service
```

### Probarlo

1. Abre `https://dsp.bitmachin.net/` (o `http://192.168.1.142:3081/` en la red
   local).
2. Escribe el PIN de seis dígitos y envía el formulario.
3. El servidor devuelve una cookie de sesión firmada y redirige a la URL
   limpia; desde ahí el navegador entra como cualquier navegador autenticado.

La página solo se sirve a peticiones `GET` sin sesión válida cuya autoridad esté
en la lista de emparejamiento. El formulario hace `POST /pair` con
`application/x-www-form-urlencoded` y el PIN no va en la URL. Tras cinco fallos
desde la misma IP, esa IP queda bloqueada cinco minutos; cuando se agotan los 50
fallos del proceso hay que reiniciar el servicio para generar un PIN nuevo. Lee
el PIN antes de probar y evita intentos a ciegas.

## Actualizar desde upstream

```sh
./local-changes/sync-upstream.sh          # prepara la fusión de upstream, sin publicar
./local-changes/sync-upstream.sh --push   # publica, abre el PR y lo fusiona
```

Es la única vía de actualización: el botón *Sync fork* descartaría tus commits.
Como la rama de trabajo solo acepta cambios por pull request, la actualización
entra **fusionando** upstream dentro de una rama de sincronización, no rebasando:
un rebase reescribe commits y ningún PR puede publicar historia reescrita.
`--ayuda` lista sus opciones.

El script hace, en este orden:

1. se niega a ejecutarse si hay cambios sin commitear;
2. `git fetch upstream --prune`;
3. deja `master` en `upstream/master` (y lo publica, si es `--push`);
4. crea una rama `sync/upstream-<fecha>` desde la rama de trabajo (por defecto
   `local/custom`) y **fusiona** `upstream/master` en ella;
5. regenera `local-changes/patches/` dentro de esa rama;
6. con `--push`, publica la rama, abre el PR contra la rama de trabajo y lo
   fusiona.

Si hay conflictos, la fusión queda a medias y el script sale con error:
resuélvelos, haz `git add` y `git commit`, y vuelve a lanzar el script para
regenerar la serie. Para volver atrás, `git merge --abort`.

El script trabaja por defecto con `local/custom`; para preparar la fusión en
otra rama de trabajo, por ejemplo la reproducción, pásale
`BRANCH=replay/upstream-20261218 ./local-changes/sync-upstream.sh`.

Si upstream ya absorbe parte de un cambio tuyo, resuelve el conflicto dejando
solo lo que falte y continúa la fusión. Aquí no hay `git rebase --continue` ni
`--skip`: la actualización no reescribe historia.

Después de sincronizar conviene reconstruir:

```sh
pnpm install && pnpm run build
```

## Reconstruir los cambios sobre una copia limpia

`apply-patches.sh` aplica la serie completa sobre el commit en el que estés, y
localiza los parches por su propia ruta. Sirve para partir de upstream recién
descargado en vez de tu rama. Copia la carpeta fuera del repositorio antes de
cambiar de rama: `local-changes/` está versionada en las ramas de trabajo y no
en `master`, así que un `checkout` a `master` la borraría.

```sh
cp -r local-changes /tmp/local-changes
git fetch upstream
git checkout -b intento upstream/master
/tmp/local-changes/apply-patches.sh
```

Aplica con `git am --3way`, que resuelve solo los solapes triviales. Si un
parche falla, `git am` deja el conflicto en el árbol: resuélvelo, `git add` y
`git am --continue`; para cancelar, `git am --abort`.

## Añadir un cambio nuevo

La rama por defecto `local/custom` **no acepta pushes directos**: un ruleset
exige que todo cambio entre por pull request. El ciclo es el de siempre, más el
PR:

```sh
git switch -c mejora/mi-cambio local/custom
# ... editas y commiteas ...
git push -u origin mejora/mi-cambio
gh api -X POST repos/{owner}/{repo}/pulls \
  -f title="mejora: lo que sea" -f head=mejora/mi-cambio -f base=local/custom
gh api -X PUT repos/{owner}/{repo}/pulls/<n>/merge -f merge_method=merge
gh api -X DELETE repos/{owner}/{repo}/git/refs/heads/mejora%2Fmi-cambio
git switch local/custom && git pull --ff-only
```

Un push directo a `local/custom` falla con `GH013: Changes must be made through a
pull request`, así que la regla no depende de tu memoria.

`gh pr create` y `gh pr merge` hacen lo mismo en una versión reciente de la CLI.
La 2.45 instalada falla —«papulo79 does not have the correct permissions»— porque
consulta el campo GraphQL `hasPullRequests`, que GitHub retiró con los ajustes de
PR de 2026; por eso aquí se usan los endpoints REST.

## Relación con la carpeta externa `deepseek-harness-web/`

El lanzador y sus notas viven fuera del repositorio, en
`~/Desarrollo/deepseek-harness-web/`. Ahí sigue un `lan-movil.patch` de 78
ficheros y 3037 líneas: es una **iteración anterior** del mismo cambio, ya
sustituida por `local-changes/patches/`. No lo borres sin más:
`arrancar-web.sh` lo usa como último recurso.

El lanzador decide si el cambio está aplicado con `cambio_presente()`, que exige
`--pairing-host` en `packages/bundle/web-app/src/startup.ts` y
`authorizePairing` en
`packages/host/authentication-token/src/browser-auth.ts`.

**El riesgo que introduce la rama.** Si el repositorio está en `master` —espejo
limpio de upstream, sin el cambio—, el lanzador antiguo lo considera ausente y
aplica `lan-movil.patch` **sobre master**, lo que ensucia el espejo y te deja
ejecutando la versión vieja sin avisar. `local-changes/arrancar-web.sh` corrige
esto: si el cambio falta y existe la rama `local/custom` con el árbol limpio,
hace `checkout` de esa rama en vez de parchear, y se niega a parchear `master`
mientras esa rama exista. Cuando no existe —un clon recién hecho— sí aplica
parches sobre `master`, que es la única vía. Prefiere la serie versionada del
repositorio sobre la copia suelta y la aplica **entera**, no solo el primer
parche.

## Instalar el lanzador

El lanzador **ya está en el repositorio**: [`arrancar-web.sh`](arrancar-web.sh) es
la fuente de verdad. Lo que vive fuera es la *instalación*, y conviene que sea
así: `local-changes/` solo existe en las ramas de trabajo y no en `master`, de
modo que una copia dentro del repositorio desaparece en cuanto el árbol queda en
`master` —justo cuando más falta hace para volver a la rama. El servicio de
usuario `dsh-web.service` ejecuta directamente la copia versionada, así que no
depende de la copia instalada fuera del repositorio.

Instálalo, o actualízalo tras cambiarlo, con:

```sh
cp local-changes/arrancar-web.sh ~/Desarrollo/deepseek-harness-web/arrancar-web.sh
```

`sync-upstream.sh` refresca esa copia por su cuenta cuando la versionada cambia,
así que el `cp` solo hace falta si no usas el script.

También puedes ejecutarlo directamente desde el repositorio, sin instalar nada:

```sh
./local-changes/arrancar-web.sh
```

En ese caso la huella de compilación vive en `$REPO/.artifacts/`, que git
ignora, así que no ensucia el árbol. El lanzador deduce la raíz del repositorio
de su propia ubicación, así que sirve en cualquier máquina y con cualquier ruta
de clonado; `DSH_REPO` o `--repo` solo hacen falta para apuntar a otro checkout,
y `DSH_SELLO` para elegir otra huella. La copia instalada fuera del repositorio
no puede deducirla y cae en la ruta conocida.

En cada arranque consulta `upstream` y `origin` y avisa —sin bloquear nada— de
los commits nuevos de upstream (hay que sincronizar con `sync-upstream.sh`), de
los que tengas sin publicar y de los que estén en el fork y no en local. Si no
hay red, lo dice y arranca igual. `--sin-avisos` desactiva la consulta.

Un detalle esperado: la huella incluye el commit y el estado de git, así que el
primer arranque tras cualquier commit reconstruye una vez (`pnpm run build`)
aunque el código sea idéntico.

## Protección del fork

Aunque el repositorio es público, **la escritura es solo tuya**:

- El único colaborador es `papulo79`, con rol `admin`. Nadie más puede empujar,
  fusionar ni reescribir ramas.
- `pull_request_creation_policy` está en `collaborators_only`: cualquiera puede
  leer y comentar, pero solo un colaborador abre PRs.
- El ruleset «proteger las ramas del fork» aplica la regla `deletion` a
  `local/custom` y `master`, así que GitHub rechaza borrarlas.
- El ruleset «la rama de trabajo solo por PR» aplica `pull_request` (0
  revisiones obligatorias) y `non_fast_forward` a `local/custom`: los pushes
  directos y los force-push se rechazan, y todo cambio entra por pull request.
- Las ramas `replay/upstream-20261017` y `replay/upstream-20261218` no están
  protegidas: admiten pushes directos y no exigen PR.

Lo que un repositorio público no permite evitar es que otros lo lean o lo
bifurquen. Si algún día necesitas privacidad, hay que pasar a un espejo —un
repositorio nuevo que no sea fork— y subir ahí las ramas.

## Reglas para convivir con los gates del repositorio

- **Ningún `README.md` en esta carpeta.** El gate `verify-translation-pairing`
  trata cualquier fichero llamado `README.md` como documentación de producto y
  exige su pareja en chino y su registro. Por eso este documento se llama
  `GUIDE.md`.
- **`local-changes/` queda fuera de la serie de parches**, por decisión
  explícita en `export-patches.sh`: es infraestructura del fork, no un cambio de
  producto. La carpeta viaja igualmente en los commits de la rama.
- **`.gitattributes` propio de la carpeta.** `local-changes/.gitattributes`
  desactiva el chequeo de espacios para `patches/*.patch`: las líneas de
  contexto de un diff unificado empiezan por un espacio que es formato, no
  contenido, y `git diff --check` las marcaría como error. Así el
  `.gitattributes` de la raíz no se toca.
- **Los planes y specs viven en `local-changes/docs/`, no en `docs/`.** El árbol
  `docs/` es documentación de producto y sus gates (`doc-typecheck`,
  `verify-translation-pairing`) exigen que todo lo que hay ahí compile y tenga
  pareja en chino. Sacarlos de ahí deja los gates limpios **sin modificar
  ningún fichero de upstream**.

## Ficheros de esta carpeta

| Fichero | Para qué sirve |
| --- | --- |
| `GUIDE.md` | Este documento. |
| `.gitattributes` | Exime a `patches/*.patch` del chequeo de espacios. |
| `docs/` | Guía de uso actual del móvil y diseño/plan históricos del cambio de LAN pairing, fuera de los gates de producto. |
| `sync-upstream.sh` | Trae upstream, fusiona la rama de trabajo y regenera la serie. |
| `export-patches.sh` | Regenera `patches/` desde los commits de la rama actual. |
| `apply-patches.sh` | Aplica `patches/` sobre el commit actual. |
| `arrancar-web.sh` | Copia versionada del lanzador web; el servicio `dsh-web.service` la ejecuta directamente. Si usas la copia externa, cópiala sobre la de `deepseek-harness-web/`. |
| `patches/*.patch` | La serie de cambios, en orden. |
