import { describe, it, expect } from 'vitest'
import { maskPhones } from '../mask-phones.js'

describe('maskPhones', () => {
  it.each([
    ['27831234567@s.whatsapp.net', '[phone]@s.whatsapp.net'],
    ['27831234567:12@c.us', '[phone]:12@c.us'],
    ['wa:27831234567-1612345678@g.us', 'wa:[phone]-1612345678@g.us'],
    ['http://waha/x_27831234567%40c.us.jpg', 'http://waha/x_[phone]%40c.us.jpg'],
    ['photos/27831234567-1612345678/A.jpg', 'photos/[phone]-1612345678/A.jpg'],
  ])('masks %s', (input, expected) => {
    expect(maskPhones(input)).toBe(expected)
  })

  it('keeps current group ids and LIDs, which hold no phone number', () => {
    expect(maskPhones('120363402479181080@g.us')).toBe('120363402479181080@g.us')
    expect(maskPhones('27821234567@lid')).toBe('27821234567@lid')
  })
})
