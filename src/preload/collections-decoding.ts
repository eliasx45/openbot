import {
  isCollectionCalendarItem,
  isCollectionDescription,
  isCollectionEntryNote,
  isCollectionInfo,
  isCollectionInsertResult,
  isCollectionRowsPage,
} from "@openbot/contracts/collections";
import { guardedDecoder, guardedListDecoder } from "@openbot/contracts/ipc-decoding";
import { isNumber } from "@openbot/contracts/runtime-values";

export const decodeCollectionList = guardedListDecoder(isCollectionInfo, "collections response");
export const decodeCollectionDescription = guardedDecoder(isCollectionDescription, "collection response");
export const decodeCollectionRows = guardedDecoder(isCollectionRowsPage, "collection rows response");
export const decodeCollectionVersion = guardedDecoder(isNumber, "collection version response");
export const decodeCollectionInsert = guardedDecoder(isCollectionInsertResult, "new collection entry response");
export const decodeCollectionEntryNote = guardedDecoder(isCollectionEntryNote, "entry note response");
export const decodeCollectionCalendar = guardedListDecoder(isCollectionCalendarItem, "collection calendar response");
