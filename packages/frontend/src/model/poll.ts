import {
  addDoc,
  CollectionReference,
  DocumentReference,
  FirestoreDataConverter,
  setDoc,
  SetOptions,
} from "firebase/firestore";

export class PollReference {
  dbref: DocumentReference<Poll>;
  constructor(ref: DocumentReference<any>) {
    this.dbref = ref.withConverter(PollConverter);
  }

  get id(): string {
    return this.dbref.id;
  }

  update(data: any, options?: SetOptions): Promise<void> {
    return setDoc(this.dbref, data, options);
  }
}

export class PollCollectionReference {
  dbref: CollectionReference<Poll>;
  constructor(ref: CollectionReference<any>) {
    this.dbref = ref.withConverter(PollConverter);
  }

  async add(poll: Poll): Promise<PollReference> {
    const ref = await addDoc(this.dbref, poll);
    return new PollReference(ref);
  }
}

export interface Poll {
  ref: PollReference;
  type: string;
  location?: string;
  description?: string;
  cancelled?: boolean;
  resolved: string | null;
  clone: () => Poll;
}

export const PollConverter: FirestoreDataConverter<Poll> = {
  toFirestore(poll: Poll): object {
    const data: any = {
      type: poll.type,
      cancelled: !!poll.cancelled,
      resolved: poll.resolved ?? null,
    };
    if (poll.location) {
      data.location = poll.location;
    }
    if (poll.description) {
      data.description = poll.description;
    }
    return data;
  },

  fromFirestore(snapshot: any, options: any): Poll {
    const data = snapshot.data(options);
    return new PollFromDb(
      new PollReference(snapshot.ref),
      data.type,
      data.location,
      data.description,
      !!data.cancelled,
      data.resolved ?? null
    );
  },
};

export class PollFromDb implements Poll {
  constructor(
    public ref: PollReference,
    public type: string,
    public location?: string,
    public description?: string,
    public cancelled?: boolean,
    public resolved: string | null = null
  ) {}

  get id() {
    return this.ref.id;
  }

  clone(): Poll {
    return new PollFromDb(
      this.ref,
      this.type,
      this.location,
      this.description,
      this.cancelled,
      this.resolved
    );
  }

  static empty(): Poll {
    return new PollFromDb({ dbref: null } as any, "", "", "", false, null);
  }
}
