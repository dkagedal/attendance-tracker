import {
  collection,
  doc,
  DocumentReference,
  Firestore,
} from "firebase/firestore";
import { UID } from "../datamodel";
import { BandEventCollectionReference, BandEventReference } from "./bandevent";
import { PollCollectionReference, PollReference } from "./poll";
import {
  JoinRequestCollectionReference,
  JoinRequestReference,
} from "./joinrequest";
import { MemberCollectionReference, MemberReference } from "./member";

export interface Section {
  id: string;
  name: string;
  emoji: string;
}

export class BandReference {
  dbref: DocumentReference<Band>;
  constructor(ref: DocumentReference<any>) {
    this.dbref = ref.withConverter(BandConverter);
  }
  get id() {
    return this.dbref.id;
  }

  events(): BandEventCollectionReference {
    return new BandEventCollectionReference(collection(this.dbref, "events"));
  }

  event(eventid: string) {
    return new BandEventReference(doc(this.dbref, "events", eventid));
  }

  polls(): PollCollectionReference {
    return new PollCollectionReference(collection(this.dbref, "polls"));
  }

  poll(pollid: string): PollReference {
    return new PollReference(doc(this.dbref, "polls", pollid));
  }

  members(): MemberCollectionReference {
    return new MemberCollectionReference(collection(this.dbref, "members"));
  }

  member(memberid: string) {
    return new MemberReference(doc(this.dbref, "members", memberid));
  }

  join_requests(): JoinRequestCollectionReference {
    return new JoinRequestCollectionReference(
      collection(this.dbref, "join_requests")
    );
  }

  join_request(uid: UID): JoinRequestReference {
    return new JoinRequestReference(doc(this.dbref, "join_requests", uid));
  }
}

export function band(db: Firestore, bandid: string): BandReference {
  return new BandReference(doc(db, "bands", bandid));
}

// Not needed:
// export function bands(db: Firestore) { return new BandQuery(db, "bands")); }

class BandConverter {
  static toFirestore(band: Band) {
    return {
      display_name: band.display_name,
      ...(band.logo && { logo: band.logo }),
      ...(band.timezone && { timezone: band.timezone }),
      ...(band.sections &&
        band.sections.length > 0 && { sections: band.sections }),
    };
  }

  static fromFirestore(snapshot, options): Band {
    const data = snapshot.data(options);
    return new Band(
      new BandReference(snapshot.ref),
      data.display_name,
      data.logo,
      data.sections || [],
      data.timezone
    );
  }
}

export class Band {
  constructor(
    public ref: BandReference,
    public display_name: string,
    public logo?: string,
    public sections: Section[] = [],
    public timezone?: string
  ) {}
}
