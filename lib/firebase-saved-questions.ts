'use client'

import { getFirebaseDb, getFirebaseAuth } from '@/lib/firebase'
import { getQuestionOptions } from '@/lib/question-options'
import {
  collection,
  addDoc,
  deleteDoc,
  query,
  where,
  getDocs,
  doc,
  Timestamp,
} from 'firebase/firestore'

// In-memory cache for saved questions
let savedQuestionsCache: SavedQuestion[] | null = null
let cacheInitialized = false

export interface SavedQuestion {
  id: string
  userId: string
  questionId: string
  coachingId: string
  testId: string
  question: string
  options?: string[]
  option_1: string
  option_2: string
  option_3: string
  option_4: string
  answer: string
  section_id: string
  positive_marks: number
  negative_marks: number
  savedAt: Timestamp
  // Optional fields for enhanced filtering and organization
  coachingName?: string
  subject?: string
  testDate?: string
  examType?: string
  tags?: string[]
}

const COLLECTION_NAME = 'saved_questions'

export async function saveQuestion(question: any, coachingId: string, testId: string): Promise<void> {
  try {
    const auth = await getFirebaseAuth()
    const db = await getFirebaseDb()

    if (!auth?.currentUser) {
      console.warn('User not authenticated')
      return
    }

    const questionsRef = collection(db, COLLECTION_NAME)

    // Check if already saved
    const q = query(
      questionsRef,
      where('userId', '==', auth.currentUser.uid),
      where('questionId', '==', question.id),
      where('coachingId', '==', coachingId)
    )

    const existingSnap = await getDocs(q)
    if (!existingSnap.empty) {
      console.log('Question already saved')
      return
    }

    // Save new question
    await addDoc(questionsRef, {
      userId: auth.currentUser.uid,
      questionId: question.id,
      coachingId,
      testId,
      question: question.question,
      options: getQuestionOptions(question),
      option_1: question.option_1,
      option_2: question.option_2,
      option_3: question.option_3,
      option_4: question.option_4,
      answer: question.answer,
      section_id: question.section_id,
      positive_marks: question.positive_marks,
      negative_marks: question.negative_marks,
      savedAt: Timestamp.now(),
    })
  } catch (error) {
    console.error('Error saving question:', error)
    throw error
  }
}

export async function getSavedQuestions(): Promise<SavedQuestion[]> {
  try {
    const auth = await getFirebaseAuth()
    const db = await getFirebaseDb()

    if (!auth?.currentUser) {
      return []
    }

    const questionsRef = collection(db, COLLECTION_NAME)
    const q = query(questionsRef, where('userId', '==', auth.currentUser.uid))

    const snapshot = await getDocs(q)
    const saved = snapshot.docs.map(doc => ({
      ...doc.data(),
      id: doc.id,
      savedAt: doc.data().savedAt,
    })) as SavedQuestion[]

    return saved.sort((a, b) => b.savedAt.toMillis() - a.savedAt.toMillis())
  } catch (error) {
    console.error('Error fetching saved questions:', error)
    throw error
  }
}

export async function removeSavedQuestion(docId: string): Promise<void> {
  try {
    const db = await getFirebaseDb()
    const docRef = doc(db, COLLECTION_NAME, docId)
    await deleteDoc(docRef)
  } catch (error) {
    console.error('Error removing saved question:', error)
    throw error
  }
}

export async function isSavedQuestion(questionId: string, coachingId: string): Promise<boolean> {
  try {
    // Check cache first
    if (cacheInitialized && savedQuestionsCache !== null) {
      return savedQuestionsCache.some(sq => sq.questionId === questionId && sq.coachingId === coachingId)
    }

    const auth = await getFirebaseAuth()
    const db = await getFirebaseDb()

    if (!auth?.currentUser) {
      return false
    }

    const questionsRef = collection(db, COLLECTION_NAME)
    const q = query(
      questionsRef,
      where('userId', '==', auth.currentUser.uid),
      where('questionId', '==', questionId),
      where('coachingId', '==', coachingId)
    )

    const snapshot = await getDocs(q)
    return !snapshot.empty
  } catch (error) {
    console.error('Error checking saved question:', error)
    return false
  }
}

// Cache management functions
export async function initializeSavedQuestionsCache(): Promise<void> {
  try {
    if (cacheInitialized) return

    const saved = await getSavedQuestions()
    savedQuestionsCache = saved
    cacheInitialized = true
    console.log('[v0] Initialized saved questions cache with', saved.length, 'questions')
  } catch (error) {
    console.error('Error initializing cache:', error)
    cacheInitialized = true
    savedQuestionsCache = []
  }
}

export function getSavedQuestionsFromCache(coachingId?: string): SavedQuestion[] {
  if (!cacheInitialized || savedQuestionsCache === null) {
    return []
  }

  if (coachingId) {
    return savedQuestionsCache.filter(sq => sq.coachingId === coachingId)
  }

  return savedQuestionsCache
}

export function addToSavedQuestionsCache(question: SavedQuestion): void {
  if (savedQuestionsCache === null) {
    savedQuestionsCache = []
  }

  // Check if already exists
  const exists = savedQuestionsCache.some(sq => sq.questionId === question.questionId && sq.coachingId === question.coachingId)
  if (!exists) {
    savedQuestionsCache.unshift(question)
  }
}

export function removeFromSavedQuestionsCache(questionId: string, coachingId: string): void {
  if (savedQuestionsCache === null) return

  savedQuestionsCache = savedQuestionsCache.filter(sq => !(sq.questionId === questionId && sq.coachingId === coachingId))
}

export function isSavedQuestionInCache(questionId: string, coachingId: string): boolean {
  if (!cacheInitialized || savedQuestionsCache === null) {
    return false
  }

  return savedQuestionsCache.some(sq => sq.questionId === questionId && sq.coachingId === coachingId)
}

// Admin function to get all questions across all users
export async function getAllSavedQuestionsForAdmin(): Promise<SavedQuestion[]> {
  try {
    const db = await getFirebaseDb()
    const questionsRef = collection(db, COLLECTION_NAME)
    const snapshot = await getDocs(questionsRef)
    
    const allQuestions = snapshot.docs.map(doc => ({
      ...doc.data(),
      id: doc.id,
      savedAt: doc.data().savedAt,
    })) as SavedQuestion[]

    return allQuestions.sort((a, b) => {
      const aTime = typeof a.savedAt === 'object' && a.savedAt && 'toMillis' in a.savedAt 
        ? (a.savedAt as any).toMillis()
        : 0
      const bTime = typeof b.savedAt === 'object' && b.savedAt && 'toMillis' in b.savedAt
        ? (b.savedAt as any).toMillis()
        : 0
      return bTime - aTime
    })
  } catch (error) {
    console.error('Error fetching all saved questions:', error)
    throw error
  }
}

// Helper function to format Firestore Timestamp
export function formatTimestamp(timestamp: any): string {
  if (!timestamp) return 'Unknown'
  
  // Check if it's a Firestore Timestamp object
  if (typeof timestamp === 'object' && 'toDate' in timestamp) {
    return timestamp.toDate().toLocaleDateString()
  }
  
  // Fallback for Date objects or timestamps
  try {
    return new Date(timestamp as any).toLocaleDateString()
  } catch {
    return 'Invalid Date'
  }
}
