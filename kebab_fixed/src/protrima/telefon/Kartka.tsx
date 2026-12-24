import React from 'react'
import { weekday } from '../data/model'

/** Dzień wyjazdu jak kartka z kalendarza: po nim najłatwiej znaleźć zamówienie na liście. */
export const Kartka = ({ d, zle }: { d?: Date; zle?: boolean }) => <span className={`t-kartka${zle ? ' zle' : ''}`}>{d ? <><b>{d.getDate()}</b><small>{weekday(d)}</small></> : <small>bez daty</small>}</span>
