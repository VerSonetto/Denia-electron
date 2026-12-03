import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { isUserPetId, listUserPets, readPetArt } from '../src/desktop-pet/library.ts'

const paint = { d: 'M4 4h8v8H4z', fill: '#abc' }
const pet = {
  version: 1, name: 'Inkling', style: 'smooth', size: 48,
  body: [{ ...paint, stroke: '#ABC123', strokeWidth: 1.5, opacity: 0.5 }],
  faces: {
    idle: [{ d: 'm8,8a4 4 0 0112 8', fill: '#111' }],
    happy: [{ d: 'M8 8q2.5-3 5 0t5 0', fill: '#222' }],
    asleep: [{ d: 'M3e0 7C3 9 5 9 7 7s4 2 6 0', fill: 'none', stroke: '#333' }],
  },
}

function tempHome(t: TestContext): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-pets-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  return home
}

function library(home: string): string {
  const dir = path.join(home, 'desktop-pets')
  fs.mkdirSync(dir)
  return dir
}

function svg(data: string): string {
  assert.match(data, /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+=*$/)
  return Buffer.from(data.slice(data.indexOf(',') + 1), 'base64').toString('utf8')
}

test('missing library is empty and malformed siblings leave valid custom pets selectable', (t) => {
  const home = tempHome(t)
  assert.deepEqual(listUserPets(home), [])
  assert.equal(readPetArt(home, 'user:inkling'), null)
  const dir = library(home)
  fs.writeFileSync(path.join(dir, 'twin.json'), JSON.stringify({ ...pet, style: 'pixel' }))
  fs.writeFileSync(path.join(dir, 'inkling.json'), JSON.stringify(pet))
  fs.writeFileSync(path.join(dir, 'broken.json'), '{')
  fs.writeFileSync(path.join(dir, 'bad.slug.json'), JSON.stringify(pet))
  assert.deepEqual(listUserPets(home), [
    { id: 'user:inkling', name: 'Inkling', style: 'smooth' },
    { id: 'user:twin', name: 'Inkling', style: 'pixel' },
  ])
  assert.equal(readPetArt(home, 'inkling'), null)
  assert.equal(readPetArt(home, 'user:broken'), null)
  assert.equal(readPetArt(home, 'user:inkling')?.name, 'Inkling')
  const pixel = readPetArt(home, 'user:twin')
  assert.ok(pixel)
  assert.match(svg(pixel.images.idle), /shape-rendering="crispEdges"/)
})

test('each smooth image paints the shared body followed by only its own expression', (t) => {
  const home = tempHome(t)
  const dir = library(home)
  const name = '雪 <fox> & friends'
  fs.writeFileSync(path.join(dir, 'fox.json'), JSON.stringify({ ...pet, name }))
  const custom = readPetArt(home, 'user:fox')
  assert.ok(custom)
  assert.equal(custom.name, name)
  for (const mood of ['idle', 'happy', 'asleep'] as const) {
    const image = svg(custom.images[mood])
    assert.match(image, /viewBox="0 0 48 48"/)
    assert.match(image, /stroke-linecap="round"/)
    assert.match(image, /stroke-linejoin="round"/)
    assert.doesNotMatch(image, /crispEdges|<rect|background|<fox>/)
    assert.deepEqual([...image.matchAll(/<path d="([^"]+)"/g)].map((match) => match[1]), [paint.d, pet.faces[mood][0]!.d])
    assert.match(image, /stroke="#ABC123"/)
    assert.match(image, /stroke-width="1.5"/)
    assert.match(image, /opacity="0.5"/)
  }
})

test('only bounded, namespaced slugs can address a local file', (t) => {
  const home = tempHome(t)
  library(home)
  fs.writeFileSync(path.join(home, 'outside.json'), JSON.stringify(pet))
  assert.equal(isUserPetId('user:0' + 'a'.repeat(39)), true)
  for (const id of [null, {}, 3, 'inkling', 'user:', 'user:-pet', 'user:Pet', 'user:pet\n',
    'user:' + 'a'.repeat(41), 'user:../outside', 'user:..\\outside', 'user:/outside',
    'user:%2e%2e%2foutside', 'user:pet.json', 'user:C:outside', 'user:a\0b']) {
    assert.equal(isUserPetId(id), false, String(id))
    assert.equal(readPetArt(home, id), null)
  }
})

test('rejects invalid document structure, unsupported attributes and malformed path data', (t) => {
  const home = tempHome(t)
  const file = path.join(library(home), 'invalid.json')
  const badLayers = [
    { ...paint, fill: 'url(#paint)' }, { ...paint, stroke: 'https://example.com/red' },
    { ...paint, fill: '#ffff' }, { ...paint, onload: 'alert(1)' }, { ...paint, href: 'other.svg' },
    { ...paint, strokeWidth: 0 }, { ...paint, strokeWidth: 49 }, { ...paint, strokeWidth: '2' },
    { ...paint, opacity: -0.1 }, { ...paint, opacity: 1.1 }, { d: paint.d },
    ...['', 'L1 1', 'M', 'M0', 'M1 2L', 'M1 2Q1 2', 'M1,,2', 'M1 2,', 'M1 2Z3',
      'M1 2A1 2 0 2 0 1 2', 'M1 2A-1 2 0 0 0 1 2', 'M1e999 2',
      'M1 2"/><script/>', 'M1 2&foo;', 'M1 2 url(#ref)'].map((d) => ({ ...paint, d })),
  ]
  const documents = [null, [], { ...pet, version: 2 }, { ...pet, name: '' }, { ...pet, name: 'a'.repeat(49) },
    { ...pet, size: 15 }, { ...pet, size: 513 }, { ...pet, size: 48.5 }, { ...pet, style: 'url' },
    { ...pet, body: 'other.svg' }, { ...pet, faces: { idle: [], happy: [] } },
    { ...pet, faces: { ...pet.faces, extra: [] } }, { ...pet, svg: '<svg/>' },
    { ...pet, faces: { ...pet.faces, asleep: [null] } }, { ...pet, body: Array(257).fill(paint) },
    ...badLayers.map((layer) => ({ ...pet, body: [layer] })),
  ]
  for (const doc of documents) {
    fs.writeFileSync(file, JSON.stringify(doc))
    assert.equal(readPetArt(home, 'user:invalid'), null, JSON.stringify(doc).slice(0, 500))
    assert.deepEqual(listUserPets(home), [])
  }
})

test('accepts the file size boundary and skips oversized and nonregular entries', (t) => {
  const home = tempHome(t)
  const dir = library(home)
  const limit = 128 * 1024
  const json = JSON.stringify(pet).padEnd(limit)
  fs.writeFileSync(path.join(dir, 'exact.json'), json)
  fs.writeFileSync(path.join(dir, 'over.json'), json + ' ')
  fs.mkdirSync(path.join(dir, 'folder.json'))
  assert.deepEqual(listUserPets(home).map((summary) => summary.id), ['user:exact'])
  assert.equal(readPetArt(home, 'user:over'), null)
  assert.equal(readPetArt(home, 'user:folder'), null)
})

test('refuses a library directory symlink or Windows junction', (t) => {
  const home = tempHome(t)
  const outside = tempHome(t)
  fs.writeFileSync(path.join(outside, 'fox.json'), JSON.stringify(pet))
  fs.symlinkSync(outside, path.join(home, 'desktop-pets'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.deepEqual(listUserPets(home), [])
  assert.equal(readPetArt(home, 'user:fox'), null)
})

test('refuses linked JSON files even when the target is another valid pet', (t) => {
  const home = tempHome(t)
  const dir = library(home)
  const inside = path.join(dir, 'fox.json')
  const outside = path.join(home, 'outside.json')
  fs.writeFileSync(inside, JSON.stringify(pet))
  fs.writeFileSync(outside, JSON.stringify(pet))
  try {
    fs.symlinkSync(inside, path.join(dir, 'alias.json'), 'file')
    fs.symlinkSync(outside, path.join(dir, 'escape.json'), 'file')
  } catch (error) {
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error
    return t.skip('File symlink creation requires Windows Developer Mode or symlink privileges')
  }
  assert.deepEqual(listUserPets(home).map((summary) => summary.id), ['user:fox'])
  assert.equal(readPetArt(home, 'user:escape'), null)
  assert.equal(readPetArt(home, 'user:alias'), null)
})
