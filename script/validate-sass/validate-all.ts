import * as path from 'path'
import { glob } from 'fs/promises'
import { listUnencodedSassVariables, SassVariable } from './validate-file'

export async function verifyInjectedSassVariables(
  outRoot: string
): Promise<void> {
  if (process.env.NODE_ENV !== 'production') {
    return
  }

  console.log(`Checking all SASS variables have been encoded correctly…`)

  const root = path.dirname(outRoot)

  const stylesheets = new Array<string>()

  const unencodedVariables = new Array<SassVariable>()

  for await (const name of glob('*.css', { cwd: outRoot })) {
    const stylesheet = path.join(outRoot, name)
    stylesheets.push(stylesheet)
    const relativePath = path.relative(root, stylesheet)
    console.log(`  Checking stylesheet: ${relativePath}…`)
    const result = await listUnencodedSassVariables(stylesheet)
    unencodedVariables.push(...result)
  }

  if (unencodedVariables.length > 0) {
    console.log(
      `SASS variables were found in the generated stylesheets. This means some styles will not render as expected at runtime.`
    )

    for (const stylesheet of stylesheets) {
      const matches = unencodedVariables.filter(v => v.fileName === stylesheet)

      if (matches.length > 0) {
        console.log(`In file: ${stylesheet}`)

        matches.forEach(v =>
          console.log(` - Line ${v.lineNumber}: '${v.text}'`)
        )
      }
    }

    console.log(
      `Look for the source of these styles under app/styles/ and ensure they are wrapped in a '#{}'.`
    )

    throw new Error()
  }
}
